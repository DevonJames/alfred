/**
 * First-stage route: chat (write/talk) vs lookup (a tool short-circuit).
 * Keyword matchers for weather/news/briefing must not run until this says lookup.
 */

export const MAX_LOOKUP_UTTERANCE_CHARS = 720;

export type UtteranceRoute = "chat" | "lookup";

const WRITING_CUE: RegExp[] = [
  /\bwrite me\b/i,
  /\b(write|rewrite|revise|redraft|edit)\b[\s\S]{0,80}\b(text|plan|version|document|section|paragraph|letter|email|copy)\b/i,
  /\bhere(?:'s| is) my (final )?version\b/i,
  /\b(one more|another) change\b.{0,40}\b(make|want)\b/i,
  /\bchange I want you to make\b/i,
  /\b(don't|dont) (need|want).{0,40}disclaimers?\b/i,
  /\bnote wherever\b/i,
  /^#{1,6}\s/m,
];

export function tooLongForLookup(text: string): boolean {
  return text.trim().length > MAX_LOOKUP_UTTERANCE_CHARS;
}

export function looksLikeWritingRequest(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if ((t.match(/\n/g)?.length ?? 0) >= 4) return true;
  return WRITING_CUE.some((re) => re.test(t));
}

/** True when Alfred should just talk or write — no weather/news/briefing/lights short-circuit. */
export function isChatUtterance(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (tooLongForLookup(t)) return true;
  if (looksLikeWritingRequest(t)) return true;
  return false;
}

export function routeUtterance(text: string): UtteranceRoute {
  return isChatUtterance(text) ? "chat" : "lookup";
}
