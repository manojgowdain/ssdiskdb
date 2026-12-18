//! Node 0.5 bitmaps use string records. Offset zero is the high bit of byte zero.
use ssdb_storage::Storage;

use crate::core::{Core, CoreError, Result, SetOptions, is_safe_integer};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

/// One single-bit operation in a BITFIELD request.
#[derive(Debug, Clone, Copy)]
pub struct BitFieldOp<'a> {
    /// GET, SET or INCRBY.
    pub operation: &'a str,
    /// Zero-based bit position.
    pub offset: f64,
    /// Defaults to zero for SET and one for INCRBY.
    pub value: Option<f64>,
}

fn bytes(value: Option<Value>) -> Vec<u8> {
    match value {
        Some(Value::Bytes(b)) => b,
        Some(Value::String(s)) => s.into_bytes(),
        _ => Vec::new(),
    }
}

impl<S: Storage> Core<S> {
    fn bit_position(&self, offset: f64) -> Result<(usize, u8)> {
        if !is_safe_integer(offset) || offset < 0.0 || offset >= self.max_bit_offset as f64 {
            return Err(CoreError::Range(
                "ERR bit offset is not an integer or out of range".into(),
            ));
        }
        let offset = offset as usize;
        Ok((offset / 8, 0x80 >> (offset % 8)))
    }

    /// Set a bit, extending the buffer with zeros and preserving its expiry.
    /// Returns the previous bit.
    #[ssdb_macros::operation(("setbit", false))]
    pub async fn setbit(&self, key: &str, offset: f64, value: f64) -> Result<u8> {
        let (index, mask) = self.bit_position(offset)?;
        if value != 0.0 && value != 1.0 {
            return Err(CoreError::Range("BIT value must be 0 or 1".into()));
        }
        let full = keys::storage_key("s", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let mut data = bytes(
            record
                .as_ref()
                .map(|r| decode_payload(&r.payload))
                .transpose()?,
        );
        if index >= data.len() {
            data.resize(index + 1, 0);
        }
        let previous = u8::from(data[index] & mask != 0);
        if value == 1.0 {
            data[index] |= mask;
        } else {
            data[index] &= !mask;
        }
        self.write_record(
            &full,
            &encode_payload(&Value::Bytes(data)),
            record.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(previous)
    }

    /// Read a bit, returning zero past the stored length.
    #[ssdb_macros::operation(("getbit", true))]
    pub async fn getbit(&self, key: &str, offset: f64) -> Result<u8> {
        let (index, mask) = self.bit_position(offset)?;
        Ok(u8::from(
            bytes(self.get(key).await?)
                .get(index)
                .is_some_and(|b| b & mask != 0),
        ))
    }

    /// Count set bits in a buffer or the UTF-8 bytes of a string.
    #[ssdb_macros::operation(("bitcount", true))]
    pub async fn bitcount(&self, key: &str) -> Result<u64> {
        Ok(bytes(self.get(key).await?)
            .iter()
            .map(|b| u64::from(b.count_ones()))
            .sum())
    }

    /// Store the combined bytes, returning their length. AND stops at the shortest
    /// input, while OR and XOR implicitly zero-pad shorter inputs.
    #[ssdb_macros::operation(("bitop", false))]
    pub async fn bitop(
        &self,
        operation: &str,
        destination: &str,
        keys: &[String],
    ) -> Result<usize> {
        let combine: fn(u8, u8) -> u8 = match operation {
            "AND" => |a, b| a & b,
            "OR" => |a, b| a | b,
            "XOR" => |a, b| a ^ b,
            _ => return Err(CoreError::Range("Unsupported BITOP operation".into())),
        };
        let Some((first, rest)) = keys.split_first() else {
            return Err(CoreError::Range(
                "BITOP requires at least one source key".into(),
            ));
        };
        let mut out = bytes(self.get(first).await?);
        for key in rest {
            let source = bytes(self.get(key).await?);
            if operation == "AND" {
                out.truncate(source.len());
            } else if source.len() > out.len() {
                out.resize(source.len(), 0);
            }
            for (a, b) in out.iter_mut().zip(source) {
                *a = combine(*a, b);
            }
        }
        let len = out.len();
        self.set(destination, &Value::Bytes(out), &SetOptions::default())
            .await?;
        Ok(len)
    }

    /// Validate every operation before writing. Node's INCRBY returns the arithmetic
    /// result but stores only whether that result is nonzero.
    #[ssdb_macros::operation(("bitfield", false))]
    pub async fn bitfield(&self, key: &str, operations: &[BitFieldOp<'_>]) -> Result<Vec<f64>> {
        for op in operations {
            if !matches!(op.operation, "GET" | "SET" | "INCRBY") {
                return Err(CoreError::Range("Unsupported BITFIELD operation".into()));
            }
            self.bit_position(op.offset)?;
        }
        let mut results = Vec::with_capacity(operations.len());
        for op in operations {
            let result = match op.operation {
                "GET" => f64::from(self.getbit(key, op.offset).await?),
                "SET" => f64::from(
                    self.setbit(key, op.offset, f64::from(op.value.unwrap_or(0.0) != 0.0))
                        .await?,
                ),
                "INCRBY" => {
                    let next =
                        f64::from(self.getbit(key, op.offset).await?) + op.value.unwrap_or(1.0);
                    self.setbit(key, op.offset, f64::from(next != 0.0)).await?;
                    next
                }
                _ => unreachable!("validated above"),
            };
            results.push(result);
        }
        Ok(results)
    }
}
