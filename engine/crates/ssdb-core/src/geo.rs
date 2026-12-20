//! Geospatial coordinates and Haversine distances from Node 0.5.
use std::collections::HashMap;

use ssdb_storage::Storage;

use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::scan::js_string;
use crate::value::{Value, decode_payload, encode_payload};

fn property<'a>(value: &'a Value, key: &str) -> &'a Value {
    match value {
        Value::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
            .unwrap_or(&Value::Undefined),
        _ => &Value::Undefined,
    }
}

fn number(value: &Value) -> f64 {
    match value {
        Value::Number(n) => *n,
        _ => f64::NAN,
    }
}

fn coordinates(entry: &Value) -> (f64, f64) {
    (
        number(property(entry, "longitude")),
        number(property(entry, "latitude")),
    )
}

fn haversine((lon1, lat1): (f64, f64), (lon2, lat2): (f64, f64)) -> f64 {
    let radians = |v: f64| v * std::f64::consts::PI / 180.0;
    let dlat = radians(lat2 - lat1);
    let dlon = radians(lon2 - lon1);
    // Use the same fdlibm family as V8 instead of the platform C runtime.
    let h = libm::sin(dlat / 2.0).powi(2)
        + libm::cos(radians(lat1)) * libm::cos(radians(lat2)) * libm::sin(dlon / 2.0).powi(2);
    6371000.0 * 2.0 * libm::atan2(h.sqrt(), (1.0 - h).sqrt())
}

#[test]
fn geodist_matches_node_at_rounding_boundaries() {
    // Seed 1 of the differential workload exposed platform trig differences.
    for (from, to, expected_km) in [
        ((0.0, 0.0), (3.0, 0.0), 333.58477993367615),
        ((0.0, 0.0), (15.0, 2.0), 1682.3472231157066),
        ((0.0, 1.0), (19.0, 2.0), 2114.8712257671345),
    ] {
        assert_eq!(haversine(from, to) / unit_scale("km"), expected_km);
    }
}

fn unit_scale(unit: &str) -> f64 {
    match unit {
        "km" => 1000.0,
        "mi" => 1609.344,
        _ => 1.0,
    }
}

fn wrong_type() -> CoreError {
    CoreError::Type("WRONGTYPE Operation against a geospatial key".into())
}

impl<S: Storage> Core<S> {
    /// Add or update members, preserving property order and destination expiry.
    #[ssdb_macros::operation(("geoadd", false))]
    pub async fn geoadd(&self, key: &str, entries: &Value) -> Result<usize> {
        let Value::Array(entries) = entries else {
            return Err(CoreError::Type("GEOADD entries must be an array".into()));
        };
        for entry in entries {
            let (lon, lat) = coordinates(entry);
            if !(-180.0..=180.0).contains(&lon) || !(-85.05112878..=85.05112878).contains(&lat) {
                return Err(CoreError::Range(format!(
                    "ERR invalid longitude,latitude pair {},{}",
                    js_string(property(entry, "longitude")),
                    js_string(property(entry, "latitude"))
                )));
            }
            if !matches!(property(entry, "member"), Value::String(_)) {
                return Err(CoreError::Type("GEOADD member must be a string".into()));
            }
        }
        let full = keys::storage_key("geo", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let current = match &record {
            None => vec![],
            Some(r) => match decode_payload(&r.payload)? {
                Value::Array(entries) => entries,
                _ => return Err(wrong_type()),
            },
        };
        let mut members = Vec::new();
        let mut positions = HashMap::new();
        for entry in current.into_iter().chain(entries.iter().cloned()) {
            let identity = property(&entry, "member").clone();
            // All valid members are strings. Preserve the position of replaced entries.
            let identity = identity.to_storage_json();
            let slot = *positions.entry(identity).or_insert(members.len());
            if slot == members.len() {
                members.push(entry);
            } else {
                members[slot] = entry;
            }
        }
        // Count identities in the original array separately (legacy duplicate rows may exist).
        let before = if let Some(r) = &record {
            let Value::Array(old) = decode_payload(&r.payload)? else {
                return Err(wrong_type());
            };
            old.iter()
                .map(|entry| property(entry, "member").to_storage_json())
                .collect::<std::collections::HashSet<_>>()
                .len()
        } else {
            0
        };
        let added = members.len() - before;
        self.write_record(
            &full,
            &encode_payload(&Value::Array(members)),
            record.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(added)
    }

    /// Read the stored geographical members for the Redis protocol.
    pub async fn geo_entries(&self, key: &str) -> Result<Vec<Value>> {
        let full = keys::storage_key("geo", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        Ok(match self.read_live_record(&full).await? {
            Some(r) => match decode_payload(&r.payload)? {
                Value::Array(a) => a,
                _ => vec![],
            },
            None => vec![],
        })
    }

    /// Return the distance between two existing members in meters, km or miles.
    #[ssdb_macros::operation(("geodist", true))]
    pub async fn geodist(
        &self,
        key: &str,
        first: &str,
        second: &str,
        unit: &str,
    ) -> Result<Option<f64>> {
        let entries = self.geo_entries(key).await?;
        let find = |member: &str| {
            entries
                .iter()
                .find(|v| matches!(property(v,"member"),Value::String(s) if s==member))
        };
        Ok(match (find(first), find(second)) {
            (Some(a), Some(b)) => {
                Some(haversine(coordinates(a), coordinates(b)) / unit_scale(unit))
            }
            _ => None,
        })
    }

    /// Return matching members in storage order, within the converted radius.
    #[ssdb_macros::operation(("geosearch", true))]
    pub async fn geosearch(
        &self,
        key: &str,
        longitude: f64,
        latitude: f64,
        radius: f64,
        unit: &str,
    ) -> Result<Vec<Value>> {
        let radius = radius * unit_scale(unit);
        Ok(self
            .geo_entries(key)
            .await?
            .iter()
            .filter(|entry| haversine((longitude, latitude), coordinates(entry)) <= radius)
            .map(|entry| property(entry, "member").clone())
            .collect())
    }
}
