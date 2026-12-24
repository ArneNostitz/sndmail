//! SPF/DKIM/DMARC verdicts in the JSON the app stores and shows. Mirrors
//! `src/services/gmail/authParser.ts`.

use regex::Regex;
use serde_json::{json, Value};
use std::sync::OnceLock;

type Verdict = (String, Option<String>);

fn unknown() -> Verdict { ("unknown".into(), None) }

/// Every `mechanism=result (detail)` in the header, in order.
fn verdicts(header: &str, mechanism: &str) -> Vec<Verdict> {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN
        .get_or_init(|| Regex::new(r"(?i)(spf|dkim|dmarc)\s*=\s*(\w+)(?:\s*\(([^)]+)\))?").expect("fixed auth pattern"))
        .captures_iter(header)
        .filter(|found| found[1].eq_ignore_ascii_case(mechanism))
        .map(|found| (found[2].to_lowercase(), found.get(3).map(|detail| detail.as_str().trim().to_owned())))
        .collect()
}

fn aggregate(spf: &str, dkim: &str, dmarc: &str) -> &'static str {
    let failed = |result: &str| matches!(result, "fail" | "hardfail");
    match dmarc {
        "pass" => return "pass",
        "fail" => return "fail",
        _ => {}
    }
    if failed(spf) && failed(dkim) { return "fail"; }
    if [spf, dkim, dmarc].iter().all(|result| *result == "unknown") { return "unknown"; }
    if spf == "pass" && dkim == "pass" && dmarc == "unknown" { return "pass"; }
    "warning"
}

/// `header` looks a header up by name, case-insensitively.
pub(super) fn parse<'a>(header: impl Fn(&str) -> Option<&'a str>) -> Option<String> {
    let (spf, dkim, dmarc) = if let Some(value) =
        header("Authentication-Results").or_else(|| header("ARC-Authentication-Results"))
    {
        let value = value.replace("\r\n", " ").replace('\n', " ");
        let first = |mechanism| verdicts(&value, mechanism).into_iter().next().unwrap_or_else(unknown);
        // A message can carry several signatures; one that verifies is enough
        let dkim = verdicts(&value, "dkim").into_iter().find(|(result, _)| result == "pass");
        (first("spf"), dkim.unwrap_or_else(|| first("dkim")), first("dmarc"))
    } else {
        let value = header("Received-SPF")?;
        let spf = verdicts(&format!("spf={}", value.trim()), "spf").into_iter().next();
        (spf.unwrap_or_else(unknown), unknown(), unknown())
    };
    let overall = aggregate(&spf.0, &dkim.0, &dmarc.0);
    let shown = |(result, detail): Verdict| -> Value { json!({"result": result, "detail": detail}) };
    Some(json!({"spf": shown(spf), "dkim": shown(dkim), "dmarc": shown(dmarc), "aggregate": overall}).to_string())
}

#[cfg(test)]
mod tests {
    use super::parse;
    use serde_json::Value;

    fn read(name: &'static str, value: &'static str) -> Value {
        let parsed = parse(|wanted| wanted.eq_ignore_ascii_case(name).then_some(value)).unwrap();
        serde_json::from_str(&parsed).unwrap()
    }

    #[test]
    fn reads_the_verdicts_gmail_writes() {
        let result = read("Authentication-Results", "mx.google.com;\r\n dkim=fail header.i=@a.com;\r\n dkim=pass header.i=@b.com;\r\n spf=softfail (google.com: not designated) smtp.mailfrom=x;\r\n dmarc=fail (p=NONE) header.from=a.com");
        assert_eq!(result["dkim"]["result"], "pass");
        assert_eq!(result["spf"]["result"], "softfail");
        assert_eq!(result["spf"]["detail"], "google.com: not designated");
        assert_eq!(result["aggregate"], "fail");
    }

    #[test]
    fn falls_back_to_received_spf_and_to_nothing() {
        let result = read("Received-SPF", "pass (google.com: designated) client-ip=1.2.3.4;");
        assert_eq!(result["spf"]["result"], "pass");
        assert_eq!(result["aggregate"], "warning");
        assert_eq!(parse(|_| None), None);
    }
}
