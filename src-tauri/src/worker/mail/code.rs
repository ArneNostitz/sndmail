//! Finds the one-time code in a mail. The same rules as `detectOtpCode` in
//! `src/utils/otpDetector.ts`; both are held to
//! `tests/fixtures/otp_code_cases.json`, so a code is recognised the same way
//! whether or not the app is open.
//!
//! A false positive replaces what the user had on the clipboard, so a code is
//! only reported when words that mean "this is a code" sit next to a token
//! that looks like one.

use std::sync::OnceLock;

use regex::Regex;

const KEYWORDS: &[&str] = &[
    "one-time code", "one time code", "onetime code", "one-time password",
    "verification code", "verify code", "security code", "login code",
    "access code", "confirmation code", "authentication code", "auth code",
    "sign-in code", "sign in code", "passcode", "otp", "2fa",
    "two-factor", "two factor", "single-use code",
    // German
    "bestätigungscode", "bestaetigungscode", "sicherheitscode",
    "verifizierungscode", "anmeldecode", "einmalcode", "einmalpasswort",
    "zugangscode", "authentifizierungscode",
    // French / Spanish / Italian / Dutch
    "code de vérification", "code de verification", "code de sécurité",
    "código de verificación", "codigo de verificacion", "código de seguridad",
    "codice di verifica", "verificatiecode", "beveiligingscode",
];

/// A bare "code" is weak evidence, but plenty of senders write nothing else.
const WEAK_KEYWORDS: &[&str] = &["code", "kode", "codigo", "código", "codice", "pin"];

/// How far from a keyword a code may sit, in characters.
const WINDOW: usize = 60;
const WEAK_WINDOW: usize = 30;

fn regex(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("fixed code regex"))
}

/// 4 to 8 digits, perhaps split for readability, or 6 to 8 capitals and digits.
fn code_shape() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    regex(&CELL, r"\b(?:[0-9][0-9 \-]{2,10}[0-9]|[A-Z0-9]{6,8})\b")
}

/// Words that make a nearby "code" something other than a login code.
fn other_kind_of_code() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    regex(&CELL, r"(?i)\b(?:promo|discount|coupon|voucher|gutschein|rabatt|order|bestell|tracking|sendungs|referral|invite|einladung|error|fehler|country|zip|post)")
}

/// ", 10117 Berlin": a number between a comma and a town is a postal code.
fn in_postal_address(around: &str, start: usize, end: usize) -> bool {
    static TOWN: OnceLock<Regex> = OnceLock::new();
    around[..start].trim_end().ends_with(',')
        && regex(&TOWN, r"^\s+[A-ZÄÖÜ][a-zäöüß]").is_match(&around[end..])
}

fn is_digits(value: &str) -> bool {
    value.bytes().all(|byte| byte.is_ascii_digit())
}

fn implausible(code: &str) -> bool {
    let digits: String = code.chars().filter(char::is_ascii_digit).collect();
    if !(4..=8).contains(&digits.len()) {
        let mixed = !digits.is_empty() && code.bytes().any(|byte| byte.is_ascii_uppercase());
        return !(mixed && (6..=8).contains(&code.len()));
    }
    // A year, or the placeholder of a template
    (digits.len() == 4 && digits.parse::<u16>().is_ok_and(|number| (1900..=2200).contains(&number)))
        || digits.bytes().all(|byte| byte == digits.as_bytes()[0])
}

/// Lines holding nothing but a code, perhaps labelled "Code:".
fn standalone_codes(raw: &str) -> Vec<String> {
    static LABEL: OnceLock<Regex> = OnceLock::new();
    let label = LABEL.get_or_init(|| {
        Regex::new(&format!(r"\b(?:{})\b", WEAK_KEYWORDS.join("|"))).expect("fixed code regex")
    });
    raw.lines()
        .map(|line| label.replace_all(&line.to_lowercase(), "").chars()
            .filter(|c| !c.is_whitespace() && !matches!(c, ':' | '.' | '-' | '–' | '—'))
            .collect::<String>())
        .filter(|bare| (5..=8).contains(&bare.len()) && is_digits(bare))
        .collect()
}

/// The code in one piece of text, the one nearest the words that qualify it.
pub(super) fn detect(raw: &str) -> Option<String> {
    let standalone = standalone_codes(raw);
    let lines: Vec<String> = raw.lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .collect();
    // A code split across a line break still reads as one. If that finds
    // nothing, another number on the line above may have run into the code.
    [" ", "\n"].iter().find_map(|separator| detect_in(&lines.join(separator), &standalone))
}

fn detect_in(text: &str, standalone: &[String]) -> Option<String> {
    let text: Vec<char> = text.chars().collect();
    // One lowercase character each, so positions match those in `text`
    let haystack: Vec<char> = text.iter().map(|c| c.to_lowercase().next().unwrap_or(*c)).collect();
    nearest(&text, &haystack, KEYWORDS, WINDOW, None)
        .or_else(|| nearest(&text, &haystack, WEAK_KEYWORDS, WEAK_WINDOW, Some(standalone)))
}

/// `standalone` marks the weak keywords, which only qualify those codes.
fn nearest(text: &[char], haystack: &[char], keywords: &[&str], window: usize, standalone: Option<&[String]>) -> Option<String> {
    let mut best: Option<(usize, String)> = None;
    for keyword in keywords {
        let keyword: Vec<char> = keyword.chars().collect();
        for at in 0..(haystack.len() + 1).saturating_sub(keyword.len()) {
            let end = at + keyword.len();
            if haystack[at..end] != keyword[..] { continue; }
            // Whole words only: "otp" turns up inside tracking tokens
            if at > 0 && haystack[at - 1].is_ascii_alphanumeric() { continue; }
            if haystack.get(end).is_some_and(char::is_ascii_alphanumeric) { continue; }

            let start = at.saturating_sub(window);
            let around: String = text[start..(end + window).min(text.len())].iter().collect();
            if standalone.is_some() && other_kind_of_code().is_match(&around) { continue; }
            for found in code_shape().find_iter(&around) {
                let mut code = found.as_str().to_owned();
                if code.chars().all(|c| c.is_ascii_digit() || matches!(c, ' ' | '-')) {
                    code.retain(|c| c.is_ascii_digit());
                }
                if implausible(&code) { continue; }
                if standalone.is_some_and(|lines| !lines.contains(&code)) { continue; }
                if in_postal_address(&around, found.start(), found.end()) { continue; }
                let distance = (start + around[..found.start()].chars().count()).abs_diff(at);
                if best.as_ref().map_or(true, |(nearest, _)| distance < *nearest) {
                    best = Some((distance, code));
                }
            }
        }
    }
    best.map(|(_, code)| code)
}

#[cfg(test)]
mod tests {
    use super::detect;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Case { name: String, subject: Option<String>, body: Option<String>, code: Option<String> }

    #[test]
    fn follows_the_contract_shared_with_the_app() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../../tests/fixtures/otp_code_cases.json")).unwrap();
        for case in cases {
            let found = case.subject.as_deref().and_then(detect).or_else(|| case.body.as_deref().and_then(detect));
            assert_eq!(found, case.code, "{}", case.name);
        }
    }
}
