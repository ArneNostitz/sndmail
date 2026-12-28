//! The app's rule-based categories, for deciding whether a new mail notifies.
//!
//! A thread gets its stored category from the app, which may be closed when the
//! mail arrives. This mirrors `src/services/categorization/ruleEngine.ts`; a
//! mail that would be sorted into Promotions must not notify as Primary only
//! because nobody has sorted it yet.

const SOCIAL_DOMAINS: &[&str] = &[
    "facebookmail.com", "facebook.com", "twitter.com", "x.com", "linkedin.com", "instagram.com",
    "pinterest.com", "tiktok.com", "reddit.com", "snapchat.com", "tumblr.com", "nextdoor.com",
    "meetup.com", "discord.com", "mastodon.social",
];
const NEWSLETTER_DOMAINS: &[&str] = &[
    "substack.com", "mailchimp.com", "convertkit.com", "beehiiv.com", "buttondown.email",
    "revue.email", "ghost.io", "tinyletter.com", "sendinblue.com", "mailerlite.com",
    "campaignmonitor.com", "constantcontact.com", "getresponse.com", "aweber.com",
];
const PROMO_PREFIXES: &[&str] = &[
    "marketing", "promo", "promotions", "deals", "offers", "sales", "shop", "store", "newsletter",
    "info", "hello",
];
const UPDATE_PREFIXES: &[&str] = &[
    "noreply", "no-reply", "notifications", "notification", "notify", "alerts", "alert",
    "donotreply", "do-not-reply", "mailer-daemon", "postmaster", "support", "billing", "account",
    "security", "verify", "confirm",
];

pub(super) fn by_rules(labels: &[String], from: Option<&str>, unsubscribable: bool) -> &'static str {
    for label in labels {
        match label.as_str() {
            "CATEGORY_PROMOTIONS" => return "Promotions",
            "CATEGORY_SOCIAL" => return "Social",
            "CATEGORY_UPDATES" => return "Updates",
            "CATEGORY_FORUMS" | "CATEGORY_PERSONAL" => return "Primary",
            _ => {}
        }
    }
    let from = from.map(str::to_lowercase);
    if let Some((local, domain)) = from.as_deref().and_then(|address| address.rsplit_once('@')) {
        if SOCIAL_DOMAINS.contains(&domain) { return "Social"; }
        if NEWSLETTER_DOMAINS.contains(&domain) { return "Newsletters"; }
        if PROMO_PREFIXES.contains(&local) { return "Promotions"; }
        if UPDATE_PREFIXES.contains(&local) { return "Updates"; }
    }
    if unsubscribable { "Promotions" } else { "Primary" }
}

#[cfg(test)]
mod tests {
    use super::by_rules;

    #[test]
    fn follows_the_app_rules_in_order() {
        let label = |name: &str| vec!["INBOX".to_owned(), name.to_owned()];
        assert_eq!(by_rules(&label("CATEGORY_PROMOTIONS"), Some("ada@example.com"), false), "Promotions");
        assert_eq!(by_rules(&label("CATEGORY_PERSONAL"), Some("deals@shop.com"), true), "Primary");
        assert_eq!(by_rules(&[], Some("x@LinkedIn.com"), false), "Social");
        assert_eq!(by_rules(&[], Some("a@substack.com"), true), "Newsletters");
        assert_eq!(by_rules(&[], Some("no-reply@bank.com"), true), "Updates");
        assert_eq!(by_rules(&[], Some("ada@example.com"), true), "Promotions");
        assert_eq!(by_rules(&[], Some("ada@example.com"), false), "Primary");
        assert_eq!(by_rules(&[], None, false), "Primary");
    }
}
