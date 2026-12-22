//! Five-field cron expressions (`minute hour day-of-month month day-of-week`),
//! in UTC, for repeating jobs (step 12.5). Fields take `*`, numbers, lists
//! (`1,15`), ranges (`1-5`) and steps (`*/10`, `0-30/5`); day-of-week 0 or 7
//! is Sunday. As in classic cron, when both day fields are restricted a day
//! matches if either does.
use crate::core::{CoreError, Result};

/// A parsed cron expression.
#[derive(Debug, Clone, PartialEq)]
pub struct Cron {
    minutes: Vec<bool>,
    hours: Vec<bool>,
    days: Vec<bool>,
    months: Vec<bool>,
    weekdays: Vec<bool>,
    any_day: bool,
    any_weekday: bool,
}

fn bad(expr: &str, why: &str) -> CoreError {
    CoreError::Type(format!("Invalid cron expression \"{expr}\": {why}"))
}

fn field(expr: &str, text: &str, min: u32, max: u32) -> Result<(Vec<bool>, bool)> {
    let mut set = vec![false; max as usize + 1];
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (
                r,
                s.parse::<u32>()
                    .ok()
                    .filter(|s| *s > 0)
                    .ok_or_else(|| bad(expr, "bad step"))?,
            ),
            None => (part, 1),
        };
        let (from, to) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (num(expr, a)?, num(expr, b)?)
        } else {
            let n = num(expr, range)?;
            (n, if step > 1 { max } else { n })
        };
        if from < min || to > max || from > to {
            return Err(bad(expr, &format!("{part} is outside {min}-{max}")));
        }
        let mut v = from;
        while v <= to {
            set[v as usize] = true;
            v += step;
        }
    }
    Ok((set, text == "*"))
}

fn num(expr: &str, text: &str) -> Result<u32> {
    text.parse()
        .map_err(|_| bad(expr, &format!("{text} is not a number")))
}

/// Days since 1970-01-01 to (year, month 1-12, day 1-31). Howard Hinnant's algorithm.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

impl Cron {
    /// Parse `minute hour day-of-month month day-of-week`.
    pub fn parse(expr: &str) -> Result<Self> {
        let parts: Vec<&str> = expr.split_whitespace().collect();
        if parts.len() != 5 {
            return Err(bad(
                expr,
                "expected 5 fields: minute hour day-of-month month day-of-week",
            ));
        }
        let (minutes, _) = field(expr, parts[0], 0, 59)?;
        let (hours, _) = field(expr, parts[1], 0, 23)?;
        let (days, any_day) = field(expr, parts[2], 1, 31)?;
        let (months, _) = field(expr, parts[3], 1, 12)?;
        let (mut weekdays, any_weekday) = field(expr, parts[4], 0, 7)?;
        if weekdays[7] {
            weekdays[0] = true;
        }
        Ok(Self {
            minutes,
            hours,
            days,
            months,
            weekdays,
            any_day,
            any_weekday,
        })
    }

    fn day_matches(&self, days_since_epoch: i64) -> bool {
        let (_, month, day) = civil(days_since_epoch);
        if !self.months[month as usize] {
            return false;
        }
        let weekday = (days_since_epoch + 4).rem_euclid(7) as usize; // 1970-01-01 was a Thursday
        match (self.any_day, self.any_weekday) {
            (true, true) => true,
            (false, true) => self.days[day as usize],
            (true, false) => self.weekdays[weekday],
            (false, false) => self.days[day as usize] || self.weekdays[weekday],
        }
    }

    /// The first matching minute strictly after `after_ms` (Unix ms), as Unix ms;
    /// `None` when nothing matches within five years (e.g. February 30).
    pub fn next_after(&self, after_ms: u64) -> Option<u64> {
        let start_minute = after_ms / 60_000 + 1;
        let first_day = (start_minute / 1440) as i64;
        for day in first_day..first_day + 5 * 366 {
            if !self.day_matches(day) {
                continue;
            }
            let from = if day == first_day {
                (start_minute % 1440) as u32
            } else {
                0
            };
            for minute_of_day in from..1440 {
                let (h, m) = (minute_of_day / 60, minute_of_day % 60);
                if self.hours[h as usize] && self.minutes[m as usize] {
                    return Some((day as u64 * 1440 + u64::from(minute_of_day)) * 60_000);
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::Cron;
    // 2026-12-22T10:07:30Z (a Tuesday)
    const T: u64 = 1_797_934_050_000;
    fn at(expr: &str) -> u64 {
        Cron::parse(expr).unwrap().next_after(T).unwrap()
    }
    #[test]
    fn next_runs() {
        assert_eq!(civil_check(), (2026, 12, 22));
        assert_eq!(at("* * * * *"), T - 30_000 + 60_000); // 10:08
        assert_eq!(at("*/15 * * * *"), T - 7 * 60_000 - 30_000 + 15 * 60_000); // 10:15
        assert_eq!(
            at("0 9 * * *") - (T - (10 * 60 + 7) * 60_000 - 30_000),
            24 * 3_600_000 + 9 * 3_600_000
        ); // tomorrow 09:00
        assert_eq!(at("30 10 * * 2"), T - 7 * 60_000 - 30_000 + 30 * 60_000); // today (Tuesday) 10:30
        assert_eq!(at("30 10 * * 3"), at("30 10 * * 2") + 86_400_000); // Wednesday
        assert_eq!(
            at("30 10 22 * 5"),
            at("30 10 * * 2"),
            "day-of-month or weekday"
        );
        assert_eq!(at("0 0 1 1 *"), 1_798_761_600_000); // 2027-01-01T00:00Z
        assert!(Cron::parse("0 0 30 2 *").unwrap().next_after(T).is_none());
        for bad in [
            "* * * *",
            "60 * * * *",
            "* 24 * * *",
            "*/0 * * * *",
            "a * * * *",
            "5-1 * * * *",
        ] {
            assert!(Cron::parse(bad).is_err(), "{bad}");
        }
    }
    fn civil_check() -> (i64, u32, u32) {
        super::civil((T / 86_400_000) as i64)
    }
}
