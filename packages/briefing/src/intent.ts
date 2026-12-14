import { looksLikeAddBriefingModule } from "./modules.js";

/** True when the user asked to clear today's daily briefing cache, not to hear the brief. */
export function looksLikeInvalidateBriefingCache(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 400) return false;
  if (!/\b(briefing|daily\s+brief)\b/i.test(t)) return false;
  if (/\b(cache|cached)\b/i.test(t)) {
    return /\b(invalidate|clear|flush|reset|refresh|bust|expire|drop|wipe)\b/i.test(t);
  }
  return (
    /\b(invalidate|bust|flush)\b/i.test(t) &&
    /\b(briefing|daily\s+brief)\b/i.test(t) &&
    !/\b(add|include|put|create|make)\b/i.test(t)
  );
}

export type BriefingIntentKind =
  | "explicitAsk"
  | "affirmOffer"
  | "declineOffer"
  | "affirmNewsOffer"
  | "declineNewsOffer"
  | "none";

export type BriefingOfferFlags = {
  offerPending?: boolean;
  newsOfferPending?: boolean;
};

/**
 * Daily-briefing asks. Do not match the adjective "brief" ("a brief summary") —
 * that used to dump the whole weather/agenda rundown on memory questions.
 */
const ASK_PATTERNS: RegExp[] = [
  /\bbriefings?\b/i,
  /\bbriefed\b/i,
  /\bbreifings?\b/i, // common typo of "briefing"
  /\b(daily|morning|evening)\s+briefs?\b/i,
  /\bmy\s+briefs?\b/i,
  /\bbrief\s+me\b/i,
  /\bbreif\s+me\b/i,
  /\b(the|my)\s+brief\b(?!\s+(summary|overview|description|note|recap|of|technique))/i,
  /\brundown\b/i,
  /\bwhat's\s+on\s+my\s+plate\b/i,
  /\bwhats\s+on\s+my\s+plate\b/i,
];

const AFFIRM_RE =
  /^(yes|yeah|yep|yup|sure|ok|okay|alright|all\s*right|go\s*ahead|please|do\s*it|ready|sounds\s*good|affirmative)([.!?]|\s|$)/i;

const DECLINE_RE =
  /\b(no|nah|nope|not\s+now|later|skip|pass|don't|dont)\b/i;

const LAUNCH_PATTERNS: RegExp[] = [
  /\blaunch(?:es|ing)?\b/i,
  /\brocket(?:s)?\b/i,
  /\bspacex\b/i,
  /\bspace\s*x\b/i,
  /\bvandenberg\b/i,
  /\bcape\s+canaveral\b/i,
];

/** True when the user asked to include rocket launches in this briefing. */
export function wantsLaunches(text: string): boolean {
  return LAUNCH_PATTERNS.some((re) => re.test(text));
}

function normalizeOfferFlags(
  offer: boolean | BriefingOfferFlags | undefined,
): Required<BriefingOfferFlags> {
  if (typeof offer === "boolean") {
    return { offerPending: offer, newsOfferPending: false };
  }
  return {
    offerPending: Boolean(offer?.offerPending),
    newsOfferPending: Boolean(offer?.newsOfferPending),
  };
}

function isDecline(trimmed: string): boolean {
  if (/\bnone of (them|those|these)\b/i.test(trimmed) || /^none[.!?]?$/i.test(trimmed)) {
    return true;
  }
  if (!DECLINE_RE.test(trimmed) || /\byes\b/i.test(trimmed)) return false;
  if (/^(no|nah|nope)\b/i.test(trimmed) || /\bnot\s+now\b/i.test(trimmed) || /\bskip\b/i.test(trimmed)) {
    return true;
  }
  return DECLINE_RE.test(trimmed) && trimmed.length < 48;
}

function isAffirm(trimmed: string): boolean {
  const normalized = trimmed
    .replace(/[.!?]+$/g, "")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length <= 48 && AFFIRM_RE.test(normalized);
}

/**
 * Deterministic briefing intent. Affirm/decline only apply when an offer is pending.
 * News-offer pending is checked before the soft briefing offer.
 */
export function detectBriefingIntent(
  text: string,
  offer: boolean | BriefingOfferFlags = false,
): BriefingIntentKind {
  const trimmed = text.trim();
  if (!trimmed) return "none";
  // A pasted plan / writing request is not "play the briefing".
  if (
    trimmed.length > 720 ||
    (trimmed.match(/\n/g)?.length ?? 0) >= 4 ||
    /^#{1,6}\s/m.test(trimmed) ||
    /\bwrite me\b/i.test(trimmed) ||
    /\bchange I want you to make\b/i.test(trimmed) ||
    /\bhere(?:'s| is) my (final )?version\b/i.test(trimmed)
  ) {
    return "none";
  }

  // "Add rocket launches to my briefing" / "clear the briefing cache" mention briefing without asking to hear it.
  if (looksLikeAddBriefingModule(trimmed)) return "none";
  if (looksLikeInvalidateBriefingCache(trimmed)) return "none";

  if (ASK_PATTERNS.some((re) => re.test(trimmed))) {
    return "explicitAsk";
  }

  const { offerPending, newsOfferPending } = normalizeOfferFlags(offer);

  if (newsOfferPending) {
    if (isDecline(trimmed)) return "declineNewsOffer";
    if (isAffirm(trimmed)) return "affirmNewsOffer";
    return "none";
  }

  if (!offerPending) return "none";

  if (isDecline(trimmed)) return "declineOffer";
  if (isAffirm(trimmed)) return "affirmOffer";

  return "none";
}
