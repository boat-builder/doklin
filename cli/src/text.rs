//! The words this program prints for a person: sizes, times, lists. JSON
//! output never passes through here — it is the worker's answer as it came.

use std::time::{SystemTime, UNIX_EPOCH};

/// A UTC day in milliseconds: day `n` is `floor(ms / DAY_MS)`, the worker's reckoning.
pub const DAY_MS: u64 = 86_400_000;

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `5,000`.
pub fn number(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, d) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(d);
    }
    out
}

/// When the UTC day after `ms` begins, on this machine's clock:
/// `05:30 (00:00 UTC)` — or `00:00 UTC` where the two are the same.
pub fn midnight_utc(ms: u64) -> String {
    match local_clock((ms / DAY_MS + 1) * DAY_MS) {
        Some(clock) if clock != "00:00" => format!("{} (00:00 UTC)", clock),
        _ => "00:00 UTC".to_string(),
    }
}

/// `05:30`: the wall clock here at `ms`, in the system's time zone.
fn local_clock(ms: u64) -> Option<String> {
    let secs = libc::time_t::try_from(ms / 1000).ok()?;
    // SAFETY: `tm` is plain data that localtime_r fills in, and both
    // pointers outlive the call.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let filled = unsafe { libc::localtime_r(&secs, &mut tm) };
    (!filled.is_null()).then(|| format!("{:02}:{:02}", tm.tm_hour, tm.tm_min))
}

/// `2026-11-06 12:11`: the day and wall clock here at `ms`, in the system's
/// time zone.
pub fn local_stamp(ms: u64) -> Option<String> {
    let secs = libc::time_t::try_from(ms / 1000).ok()?;
    // SAFETY: as in `local_clock`.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let filled = unsafe { libc::localtime_r(&secs, &mut tm) };
    (!filled.is_null()).then(|| {
        format!("{:04}-{:02}-{:02} {:02}:{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min)
    })
}

/// This machine's time zone, as its IANA name (`Asia/Kolkata`): `TZ` when it
/// names one, else what /etc/localtime leads to, else /etc/timezone. None
/// when nothing says, or `TZ` is a rule rather than a name: the domain then
/// takes a day against a time as UTC's.
pub fn local_zone() -> Option<String> {
    let named = |s: &str| -> Option<String> {
        let s = s.trim().trim_start_matches(':');
        let s = s.rsplit_once("zoneinfo/").map(|(_, zone)| zone).unwrap_or(s);
        let name = !s.is_empty()
            && !s.starts_with('/')
            && s.chars().all(|c| c.is_ascii_alphanumeric() || "/_-+".contains(c))
            && (s.contains('/') || s == "UTC" || s == "GMT");
        name.then(|| s.to_string())
    };
    // A TZ that is set is what localtime_r follows: nothing else is asked.
    if let Some(tz) = std::env::var_os("TZ").filter(|tz| !tz.is_empty()) {
        return named(&tz.to_string_lossy());
    }
    std::fs::read_link("/etc/localtime")
        .ok()
        .and_then(|link| named(&link.to_string_lossy()))
        .or_else(|| std::fs::read_to_string("/etc/timezone").ok().and_then(|zone| named(&zone)))
}

/// Today on this machine's calendar, written as a day is (`2026-12-16`):
/// the day the domain reads `today`, `friday` or `dec 20` on.
pub fn local_day(ms: u64) -> Option<String> {
    let secs = libc::time_t::try_from(ms / 1000).ok()?;
    // SAFETY: as in `local_clock`.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let filled = unsafe { libc::localtime_r(&secs, &mut tm) };
    (!filled.is_null()).then(|| format!("{:04}-{:02}-{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday))
}

pub fn size(bytes: u64) -> String {
    match bytes {
        b if b < 1024 => format!("{} B", b),
        b if b < 1024 * 1024 => format!("{:.1} KB", b as f64 / 1024.0),
        b if b < 1024 * 1024 * 1024 => format!("{:.1} MB", b as f64 / (1024.0 * 1024.0)),
        b => format!("{:.1} GB", b as f64 / (1024.0 * 1024.0 * 1024.0)),
    }
}

/// A moment on this machine's clock: its day (years since 1900, day of the
/// year), the date and the clock, in the system's time zone.
struct Local {
    day: (i32, i32),
    date: String,
    clock: String,
}

fn local(ms: u64) -> Option<Local> {
    let secs = libc::time_t::try_from(ms / 1000).ok()?;
    // SAFETY: as in `local_clock`.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let filled = unsafe { libc::localtime_r(&secs, &mut tm) };
    if filled.is_null() {
        return None;
    }
    Some(Local {
        day: (tm.tm_year, tm.tm_yday),
        date: format!("{:04}-{:02}-{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday),
        clock: format!("{:02}:{:02}", tm.tm_hour, tm.tm_min),
    })
}

/// The day after a day, by the calendar.
fn next_day((year, yday): (i32, i32)) -> (i32, i32) {
    let y = year + 1900;
    let days = if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 { 366 } else { 365 };
    if yday + 1 >= days {
        (year + 1, 0)
    } else {
        (year, yday + 1)
    }
}

/// Which day `at` is from `now`'s, by this machine's calendar: "today",
/// "yesterday", "tomorrow", or None for any other.
fn day_word(at: &Local, now: &Local) -> Option<&'static str> {
    if at.day == now.day {
        Some("today")
    } else if next_day(at.day) == now.day {
        Some("yesterday")
    } else if next_day(now.day) == at.day {
        Some("tomorrow")
    } else {
        None
    }
}

/// A time as a sentence says it, on this machine's clock: "today 10:02",
/// "yesterday 10:02", "tomorrow 10:02", else "2026-12-14 10:02".
pub fn when(ms: u64) -> String {
    match (local(ms), local(now_ms())) {
        (Some(at), Some(now)) => match day_word(&at, &now) {
            Some(day) => format!("{} {}", day, at.clock),
            None => format!("{} {}", at.date, at.clock),
        },
        _ => stamp(ms),
    }
}

/// The same, after a verb: "at 10:02" today, "yesterday at 10:02", else
/// "on 2026-12-14 at 10:02".
pub fn at_when(ms: u64) -> String {
    match (local(ms), local(now_ms())) {
        (Some(at), Some(now)) => match day_word(&at, &now) {
            Some("today") => format!("at {}", at.clock),
            Some(day) => format!("{} at {}", day, at.clock),
            None => format!("on {} at {}", at.date, at.clock),
        },
        _ => format!("at {}", stamp(ms)),
    }
}

/// "3 min ago", "2 d ago" — how long since `ms`.
pub fn ago(ms: u64) -> String {
    let secs = now_ms().saturating_sub(ms) / 1000;
    match secs {
        s if s < 60 => "just now".to_string(),
        s if s < 3600 => format!("{} min ago", s / 60),
        s if s < 86_400 => format!("{} h ago", s / 3600),
        s if s < 86_400 * 60 => format!("{} d ago", s / 86_400),
        s => format!("{} mo ago", s / (86_400 * 30)),
    }
}

/// `2026-11-13 09:12` (UTC) from epoch milliseconds, with no calendar crate:
/// the days-to-civil arithmetic is short and exact.
pub fn stamp(ms: u64) -> String {
    if ms == 0 {
        return "an unknown time".to_string();
    }
    let secs = ms / 1000;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{:04}-{:02}-{:02} {:02}:{:02} UTC", year, month, day, rem / 3600, (rem % 3600) / 60)
}

/// "a", "a and b", "a, b and c".
pub fn list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {}", rest.join(", "), last),
    }
}

pub fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{} {}", n, if n == 1 { one } else { many })
}

/// The long word for a version.
pub fn version_word(v: &str) -> &'static str {
    if v == "html" {
        "html"
    } else {
        "markdown"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_grouped_in_thousands() {
        let shown: Vec<String> = [0, 7, 999, 1000, 5000, 15_000, 100_000, 1_234_567].into_iter().map(number).collect();
        assert_eq!(shown, ["0", "7", "999", "1,000", "5,000", "15,000", "100,000", "1,234,567"]);
    }

    #[test]
    fn sizes_go_up_to_gigabytes() {
        assert_eq!(size(512), "512 B");
        assert_eq!(size(350 * 1024 * 1024), "350.0 MB");
        assert_eq!(size(1_288_490_189), "1.2 GB");
    }

    #[test]
    fn a_time_in_a_sentence_names_its_day_as_this_machine_does() {
        let now = now_ms();
        assert!(when(now).starts_with("today "), "{}", when(now));
        assert!(at_when(now).starts_with("at "), "{}", at_when(now));
        assert!(when(now - DAY_MS).starts_with("yesterday "), "{}", when(now - DAY_MS));
        assert!(when(now + DAY_MS).starts_with("tomorrow "), "{}", when(now + DAY_MS));
        let long_ago = when(now - 10 * DAY_MS);
        assert!(long_ago.len() == 16 && long_ago.as_bytes()[4] == b'-', "{}", long_ago);
        assert!(at_when(now - 10 * DAY_MS).starts_with("on "));
        assert_eq!(next_day((126, 364)), (127, 0), "2026 has 365 days");
        assert_eq!(next_day((128, 364)), (128, 365), "2028 has 366");
    }

    #[test]
    fn the_reset_is_the_next_utc_midnight_in_local_time() {
        // Whatever the zone this runs in, the sentence names 00:00 UTC, and a
        // local clock beside it only when that clock says something else.
        let said = midnight_utc(1_763_251_200_000 + 3_600_000);
        assert!(said == "00:00 UTC" || (said.ends_with(" (00:00 UTC)") && !said.starts_with("00:00")), "{}", said);
        let clock = local_clock(1_763_251_200_000).expect("a local clock");
        assert!(clock.len() == 5 && clock.as_bytes()[2] == b':', "{}", clock);
    }

    #[test]
    fn today_is_a_day_on_this_machines_calendar() {
        // 2025-11-16 12:00 UTC is the 16th in every zone but the farthest.
        let day = local_day(1_763_294_400_000).expect("a local day");
        assert!(["2025-11-15", "2025-11-16", "2025-11-17"].contains(&day.as_str()), "{}", day);
    }
}
