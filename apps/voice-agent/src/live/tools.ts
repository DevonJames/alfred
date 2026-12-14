/**
 * LiveKit Agents function tools wrapping Alfred brain ports
 * (same capabilities as cascade VoiceSessionController committed tools).
 */
import { formatNewsForDisplay, type BriefingDisplay } from "@alfred/briefing";
import { llm } from "@livekit/agents";
import {
  buildExpressionEvent,
  createId,
  type ExpressionEvent,
  type TaskCategory,
} from "@alfred/contracts";
import {
  buildRubricFromToolArgs,
  resolveReminderMatch,
  type NvcHeat,
  type NvcMode,
  type NvcRubricDisplay,
} from "@alfred/core";
import { z } from "zod";
import type { AlfredBrain } from "../brain.js";
import { saveNvcPracticeFeedback } from "../nvc-save.js";

const COMPANION_BRIEFING_REFUSAL =
  "This call is from FitnessAlly or Helmsman. Do not give the daily briefing or news headlines. Continue with what they asked.";

export type ExpressionPublisher = (event: ExpressionEvent) => void;

export function createAlfredLiveTools(
  brain: AlfredBrain,
  opts: {
    publishExpression?: ExpressionPublisher;
    /** Show the structured briefing/headline card instead of word-by-word captions. */
    showStructuredCaption?: (speech: string, display: BriefingDisplay) => void;
    /** Active NVC practice config (mode/heat/topic) for feedback persistence. */
    getNvcPractice?: () => { mode: NvcMode; heat: NvcHeat; topic: string } | null;
    /** Clear practice after feedback is saved. */
    clearNvcPractice?: () => void;
    /** Show the NVC rubric card on Talk. */
    showNvcRubric?: (speech: string, display: NvcRubricDisplay) => void;
    /** Live sidebar: what Alfred is doing right now, plus a memory to light on the graph. */
    onActivity?: (event: { text: string; memory?: { label: string; kind: "search" | "add" } }) => void;
    /** FitnessAlly and Helmsman calls. Briefing and headlines stay off. */
    sessionPolicy?: { companion: boolean };
  } = {},
) {
  const tools = {
    search_memory: llm.tool({
      description:
        "Search Alfred long-term memory for people, facts, notes, ingested docs, and past context. " +
        "Call this when the user asks about something they told you before, someone they know, or material they ingested.",
      parameters: z.object({
        query: z.string().describe("Keywords or natural-language question to search memory with"),
        limit: z.number().min(1).max(16).optional().describe("Max results (default 16)"),
      }),
      execute: async ({ query, limit }) => {
        opts.onActivity?.({
          text: `Searching memory for “${query.trim()}”`,
          memory: { label: query.trim(), kind: "search" },
        });
        const result = await brain.memory.retrieve({
          text: query,
          profileId: brain.profileId,
          sessionId: brain.sessionId,
          limit: limit ?? 16,
          memoryScope: (await import("../memory-scope.js")).getVoiceMemoryScope(),
        });
        if (!result.items.length) {
          return "No matching long-term memory found. Ask for a sharper name or keyword.";
        }
        return result.items
          .map(
            (m, i) =>
              `[${i + 1}] (id=${m.id}, source=${m.sourceId}, provider=${m.providerId}` +
              `${m.relevance !== undefined ? `, relevance=${m.relevance}` : ""}) ${m.content}`,
          )
          .join("\n");
      },
    }),

    submit_nvc_feedback: llm.tool({
      description:
        "End an NVC practice session: save dated feedback to memory, show the on-screen rubric, and return confirmation. Call exactly once when practice ends (button or natural wrap-up). Then speak a short debrief matching the summary.",
      parameters: z.object({
        overall: z.number().min(1).max(5),
        summary: z.string().describe("Short spoken-friendly overall summary"),
        observation: z.number().min(1).max(5),
        observationNote: z.string(),
        feeling: z.number().min(1).max(5),
        feelingNote: z.string(),
        need: z.number().min(1).max(5),
        needNote: z.string(),
        request: z.number().min(1).max(5),
        requestNote: z.string(),
        empathy: z.number().min(1).max(5),
        empathyNote: z.string(),
        jackalAwareness: z.number().min(1).max(5),
        jackalAwarenessNote: z.string(),
        coachNotes: z.string().optional(),
        topic: z.string().optional(),
      }),
      execute: async (args) => {
        const active = opts.getNvcPractice?.() ?? null;
        if (active?.mode === "live") {
          return "NVC Live does not score. Stay quiet unless Devon taps Help.";
        }
        const mode = active?.mode === "coach-demo" ? "coach-demo" : "me-practice";
        const heat = active?.heat ?? "mild";
        const topic = (args.topic?.trim() || active?.topic || "").trim() || "session";
        const rubric = buildRubricFromToolArgs({
          mode,
          heat,
          topic,
          overall: args.overall,
          summary: args.summary,
          observation: args.observation,
          observationNote: args.observationNote,
          feeling: args.feeling,
          feelingNote: args.feelingNote,
          need: args.need,
          needNote: args.needNote,
          request: args.request,
          requestNote: args.requestNote,
          empathy: args.empathy,
          empathyNote: args.empathyNote,
          jackalAwareness: args.jackalAwareness,
          jackalAwarenessNote: args.jackalAwarenessNote,
          coachNotes: args.coachNotes,
        });
        try {
          const saved = await saveNvcPracticeFeedback(brain, rubric);
          opts.showNvcRubric?.(args.summary, { ...rubric, markdown: saved.markdown });
          opts.clearNvcPractice?.();
          return `Saved NVC feedback as ${saved.filename}. Speak a short debrief now; the rubric is on screen.`;
        } catch (err) {
          console.error("[voice:live] submit_nvc_feedback failed:", err);
          return "Could not save NVC feedback just now. Still speak a short honest debrief.";
        }
      },
    }),

    remember_memory: llm.tool({
      description:
        "Store durable long-term memory as structured Entity and Assertion records when the user tells you lasting facts about people, places, organizations, relationships, nicknames/handles, preferences, or other things that should be recalled later. Call this whenever the user asks you to remember something — do not only acknowledge verbally.",
      parameters: z.object({
        entities: z
          .array(
            z.object({
              name: z.string(),
              entityClass: z.string().optional(),
              summary: z.string().optional(),
              email: z.string().optional(),
              telephone: z.string().optional(),
              birthDate: z.string().optional(),
            }),
          )
          .optional(),
        assertions: z
          .array(
            z.object({
              subjectName: z.string(),
              predicate: z.string(),
              objectName: z.string(),
              text: z.string().optional(),
            }),
          )
          .optional(),
        notes: z.array(z.string()).optional(),
      }),
      execute: async (args) => {
        const entities = (args.entities ?? [])
          .map((e) => ({
            name: e.name.trim(),
            entityClass: e.entityClass,
            summary: e.summary,
            email: e.email?.trim(),
            telephone: e.telephone?.trim(),
            birthDate: e.birthDate?.trim(),
          }))
          .filter((e) => e.name);
        const assertions = (args.assertions ?? [])
          .map((a) => ({
            subjectName: a.subjectName.trim(),
            predicate: a.predicate.trim(),
            objectName: a.objectName.trim(),
            text: a.text,
          }))
          .filter((a) => a.subjectName && a.predicate && a.objectName);
        const notes = (args.notes ?? []).map((n) => n.trim()).filter(Boolean);
        if (!entities.length && !assertions.length && !notes.length) {
          return "I need something concrete to remember.";
        }
        const remembered = entities[0]?.name || assertions[0]?.objectName || notes[0] || "";
        opts.onActivity?.({
          text: remembered ? `Remembering ${remembered}` : "Remembering",
          memory: remembered ? { label: remembered, kind: "add" } : undefined,
        });
        try {
          const result = await brain.structuredMemory.remember({ entities, assertions, notes });
          const parts: string[] = [];
          if (result.entitiesUpserted) parts.push(`${result.entitiesUpserted} people or things`);
          if (result.assertionsCreated) parts.push(`${result.assertionsCreated} relationships`);
          if (result.notesCreated) parts.push(`${result.notesCreated} notes`);
          return parts.length
            ? `Stored in memory (${parts.join(", ")}).`
            : "Noted in memory.";
        } catch (err) {
          console.error("[voice:live] remember_memory failed:", err);
          return "Could not store that memory just now.";
        }
      },
    }),

    update_reminder: llm.tool({
      description:
        "Update a due daily-briefing reminder when the user indicates it is done, no longer needed, already handled, or should be snoozed/rescheduled.",
      parameters: z.object({
        action: z.enum(["completed", "dismissed", "snoozed"]),
        match: z.string().optional(),
        recordId: z.string().optional(),
        snoozedUntil: z.string().optional(),
      }),
      execute: async (args) => {
        const due = await brain.listDueReminders();
        const resolved = resolveReminderMatch(due, {
          recordId: args.recordId ?? null,
          match: args.match ?? null,
        });
        if (resolved.kind === "none") {
          return "No matching due reminder to update.";
        }
        if (resolved.kind === "ambiguous") {
          const names = resolved.candidates
            .slice(0, 4)
            .map((c) => c.summary)
            .join("; ");
          return `Which reminder should I update — ${names}?`;
        }
        const target = resolved.reminder;
        if (args.action === "snoozed" && !args.snoozedUntil?.trim()) {
          return "When should I remind you again?";
        }
        try {
          await brain.reminders.setStatus(target.recordId, args.action, args.snoozedUntil);
          await brain.reminders.invalidateBriefingDay();
          if (args.action === "completed") {
            return `Cleared the reminder about ${target.summary}.`;
          }
          if (args.action === "dismissed") {
            return `Won't keep reminding about ${target.summary}.`;
          }
          return `Snoozed the reminder about ${target.summary} until ${args.snoozedUntil}.`;
        } catch (err) {
          console.error("[voice:live] update_reminder failed:", err);
          return "Could not update that reminder just now.";
        }
      },
    }),

    get_current_time: llm.tool({
      description:
        "Say the current local time or today's date. Omit place for the user's home timezone. Pass a city such as Tokyo when they name one. Not for scheduling a future event.",
      parameters: z.object({
        place: z.string().optional(),
        kind: z.enum(["time", "date"]).optional(),
      }),
      execute: async ({ place, kind }) => {
        try {
          return await brain.currentTime.getCurrentTime({
            place: place?.trim() || undefined,
            kind,
          });
        } catch (err) {
          console.error("[voice:live] get_current_time failed:", err);
          return "Could not read the clock just now.";
        }
      },
    }),

    get_weather_forecast: llm.tool({
      description:
        "Look up a live weather forecast. If the user does not name a city/place/zip, omit location and use the configured home location.",
      parameters: z.object({
        location: z.string().optional(),
        days: z.number().min(1).max(5).optional(),
      }),
      execute: async ({ location, days }) => {
        try {
          return await brain.weather.getForecast({
            location: location?.trim() || undefined,
            days,
          });
        } catch (err) {
          console.error("[voice:live] get_weather_forecast failed:", err);
          return "Could not get the weather forecast just now.";
        }
      },
    }),

    get_news_headlines: llm.tool({
      description:
        "Fetch today's top news headlines from the user's briefing sources. Call for 'what's in the news', 'any headlines', etc. Do not invent headlines.",
      parameters: z.object({}),
      execute: async () => {
        if (opts.sessionPolicy?.companion) return COMPANION_BRIEFING_REFUSAL;
        try {
          const result = await brain.news.getHeadlines();
          opts.showStructuredCaption?.(result.speech, formatNewsForDisplay(result.headlines));
          return result.speech;
        } catch (err) {
          console.error("[voice:live] get_news_headlines failed:", err);
          return "Could not pull the headlines just now.";
        }
      },
    }),

    summarize_news_article: llm.tool({
      description:
        "Fetch and summarize one headline from the last news rundown or daily briefing (or a URL). Use after get_news_headlines or play_daily_briefing when the user asks for more detail.",
      parameters: z.object({
        index: z.number().min(1).max(20).optional(),
        match: z.string().optional(),
        url: z.string().optional(),
        title: z.string().optional(),
      }),
      execute: async ({ index, match, url, title }) => {
        if (opts.sessionPolicy?.companion) return COMPANION_BRIEFING_REFUSAL;
        try {
          return await brain.news.summarizeArticle({
            index,
            match: match?.trim() || undefined,
            url: url?.trim() || undefined,
            title: title?.trim() || undefined,
          });
        } catch (err) {
          console.error("[voice:live] summarize_news_article failed:", err);
          return "Could not summarize that article just now.";
        }
      },
    }),

    get_crypto_price: llm.tool({
      description:
        "Look up a live cryptocurrency price (CoinGecko, same as the daily briefing). Default is the user's briefing crypto (usually Bitcoin).",
      parameters: z.object({
        cryptoId: z.string().optional(),
      }),
      execute: async ({ cryptoId }) => {
        try {
          return await brain.markets.getCryptoPrice({
            cryptoId: cryptoId?.trim() || undefined,
          });
        } catch (err) {
          console.error("[voice:live] get_crypto_price failed:", err);
          return "Could not get that crypto price just now.";
        }
      },
    }),

    get_metals_price: llm.tool({
      description:
        "Look up a live gold or silver price (Stooq, same as the daily briefing).",
      parameters: z.object({
        metalSymbol: z.enum(["gold", "silver"]).optional(),
      }),
      execute: async ({ metalSymbol }) => {
        try {
          return await brain.markets.getMetalsPrice({ metalSymbol });
        } catch (err) {
          console.error("[voice:live] get_metals_price failed:", err);
          return "Could not get that metals price just now.";
        }
      },
    }),

    get_earthquakes: llm.tool({
      description:
        "Look up recent earthquakes from USGS. Use scope significant for notable quakes, recent for the last hour, and place when the user names a region.",
      parameters: z.object({
        scope: z.enum(["significant", "notable"]).optional(),
        recent: z.boolean().optional(),
        place: z.string().optional(),
      }),
      execute: async ({ scope, recent, place }) => {
        try {
          return await brain.situational.earthquakes({
            scope,
            recent,
            place: place?.trim() || undefined,
          });
        } catch (err) {
          console.error("[voice:live] get_earthquakes failed:", err);
          return "Could not check earthquakes just now.";
        }
      },
    }),

    get_weather_alerts: llm.tool({
      description:
        "Look up active National Weather Service warnings and advisories. Omit location for home. This is not the temperature forecast.",
      parameters: z.object({
        location: z.string().optional(),
      }),
      execute: async ({ location }) => {
        try {
          return await brain.situational.weatherAlerts({
            location: location?.trim() || undefined,
          });
        } catch (err) {
          console.error("[voice:live] get_weather_alerts failed:", err);
          return "Could not check weather alerts just now.";
        }
      },
    }),

    get_space_weather: llm.tool({
      description:
        "Look up NOAA geomagnetic storm scales and whether aurora is more likely.",
      parameters: z.object({}),
      execute: async () => {
        try {
          return await brain.situational.spaceWeather();
        } catch (err) {
          console.error("[voice:live] get_space_weather failed:", err);
          return "Could not check space weather just now.";
        }
      },
    }),

    get_natural_events: llm.tool({
      description:
        "Look up open wildfires and volcanoes from NASA EONET.",
      parameters: z.object({
        kind: z.enum(["wildfires", "volcanoes", "both"]).optional(),
      }),
      execute: async ({ kind }) => {
        try {
          return await brain.situational.naturalEvents({ kind });
        } catch (err) {
          console.error("[voice:live] get_natural_events failed:", err);
          return "Could not check natural events just now.";
        }
      },
    }),

    get_exchange_rate: llm.tool({
      description:
        "Convert currencies with European Central Bank rates, or compare a rate with about a week ago. Not for Bitcoin or gold.",
      parameters: z.object({
        amount: z.number().optional(),
        from: z.string(),
        to: z.string(),
        change: z.boolean().optional(),
      }),
      execute: async ({ amount, from, to, change }) => {
        try {
          return await brain.situational.exchangeRate({
            amount,
            from: from.trim(),
            to: to.trim(),
            change,
          });
        } catch (err) {
          console.error("[voice:live] get_exchange_rate failed:", err);
          return "Could not get that exchange rate just now.";
        }
      },
    }),

    get_hacker_news: llm.tool({
      description:
        "Read the Hacker News front page. Use topic ai when the user asks about AI on Hacker News or what developers are discussing in AI.",
      parameters: z.object({
        topic: z.enum(["general", "ai"]).optional(),
      }),
      execute: async ({ topic }) => {
        try {
          return await brain.situational.hackerNews({ topic });
        } catch (err) {
          console.error("[voice:live] get_hacker_news failed:", err);
          return "Could not read Hacker News just now.";
        }
      },
    }),

    control_studio_lights: llm.tool({
      description:
        "Control local Elgato Key Lights: on/off, brighter/dimmer, warmer/cooler, or set brightness/color. Omit target for all lights.",
      parameters: z.object({
        action: z.enum(["on", "off", "brighter", "dimmer", "warmer", "cooler", "set", "status"]),
        target: z.string().optional(),
        brightness: z.number().optional(),
        temperature: z.union([z.string(), z.number()]).optional(),
      }),
      execute: async (args) => {
        try {
          return await brain.lights.control({
            action: args.action,
            target: args.target?.trim() || undefined,
            brightness: args.brightness,
            temperature: args.temperature,
          });
        } catch (err) {
          console.error("[voice:live] control_studio_lights failed:", err);
          return "Could not reach the lights just now.";
        }
      },
    }),

    get_fitness_plan: llm.tool({
      description:
        "Read the whole FitnessAlly day. Call for a general question about today's plan. For one workout, one meal, or the pills still due, use get_fitness_workout, get_fitness_meal, or get_fitness_medicine.",
      parameters: z.object({}),
      execute: async () => brain.fitness.planSpeech(),
    }),

    get_fitness_workout: llm.tool({
      description:
        "Say the workout scheduled today. Call when the user asks what workout they are doing or what they are training. Do not invent a workout.",
      parameters: z.object({}),
      execute: async () => brain.fitness.workoutSpeech(),
    }),

    get_fitness_meal: llm.tool({
      description:
        "Say one meal from today's plan. Call for breakfast, lunch, dinner, or a snack. Do not invent a meal.",
      parameters: z.object({
        meal: z.enum(["breakfast", "lunch", "dinner", "snack"]),
      }),
      execute: async ({ meal }) => brain.fitness.mealSpeech(meal),
    }),

    get_fitness_medicine: llm.tool({
      description:
        "Say which pills and supplements are still due today. Call for 'what pills do I need to take', 'what supplements do I need to take', and 'what is still untaken'. Do not invent products.",
      parameters: z.object({}),
      execute: async () => brain.fitness.medicineSpeech(),
    }),

    get_fitness_focus: llm.tool({
      description:
        "Read the FitnessAlly recipe or workout on the user's screen, including the batch size they selected. Call for ingredients, spices, amounts, steps, or the open recipe or workout. Answer from the card. Do not ask which recipe when a card is present.",
      parameters: z.object({}),
      execute: async () => brain.fitness.focusSpeech(),
    }),

    get_finance_plan: llm.tool({
      description:
        "Read today's Helmsman bills, card minimums, debts, and payoff plan. Call when the user asks what is due or how to pay balances down. Pay minimums, then extra to the highest APR. Do not invent balances.",
      parameters: z.object({}),
      execute: async () => brain.finance.planSpeech(),
    }),

    get_finance_focus: llm.tool({
      description:
        "Read the Helmsman charge, account, debt, budget, or payoff on screen. Answer from the card. Do not ask which charge when a card is present. To look a charge up on the web, call delegate_task with category browser and the merchant, amount, and date from the card.",
      parameters: z.object({}),
      execute: async () => brain.finance.focusSpeech(),
    }),

    log_medicine: llm.tool({
      description:
        "Update today's medicine and supplement checklist. Call when the user says they took their pills or supplements, took everything except one, or undid one. Do not call this to answer what they still need to take; use get_fitness_medicine for that. Do not invent products. If the result says a name is ambiguous, ask which one.",
      parameters: z.object({
        mode: z.enum(["only", "all", "except", "undo", "status"]),
        period: z.enum(["morning", "midday", "evening"]).optional(),
        names: z.array(z.string()).optional(),
      }),
      execute: async (args) => {
        try {
          return await brain.medicine.log(args);
        } catch (err) {
          console.error("[voice:live] log_medicine failed:", err);
          return "I couldn't update the medicine log just now.";
        }
      },
    }),

    invalidate_briefing_cache: llm.tool({
      description:
        "Clear today's daily briefing cache so the next briefing rebuilds from live sources. " +
        "Call when the user asks to invalidate, clear, flush, bust, or refresh the briefing cache. " +
        "Do not play the briefing unless they also asked for it.",
      parameters: z.object({}),
      execute: async () => {
        if (opts.sessionPolicy?.companion) return COMPANION_BRIEFING_REFUSAL;
        try {
          await brain.briefing.invalidateTodayCache();
          return "I've cleared today's daily briefing cache. The next briefing will rebuild from live sources.";
        } catch (err) {
          console.error("[voice:live] invalidate_briefing_cache failed:", err);
          return "I couldn't clear the briefing cache just now.";
        }
      },
    }),

    play_daily_briefing: llm.tool({
      description:
        "Generate and return today's daily briefing speech when the user asks for the briefing or affirms a soft offer (e.g. 'brief me', 'yes', 'go ahead' after being offered the briefing).",
      parameters: z.object({
        userText: z
          .string()
          .optional()
          .describe("The user utterance that triggered the briefing, if available"),
      }),
      execute: async ({ userText }) => {
        if (opts.sessionPolicy?.companion) return COMPANION_BRIEFING_REFUSAL;
        opts.onActivity?.({ text: "Running the daily briefing" });
        try {
          const decision = await brain.briefing.handleUserTurn(
            userText?.trim() || "brief me",
          );
          if (decision.action === "play" || decision.action === "playNews") {
            if (decision.newsHeadlines?.length) {
              brain.news.rememberHeadlines(decision.newsHeadlines);
            }
            return decision.speech;
          }
          if (decision.action === "decline") {
            return decision.speech;
          }
          const payload = await brain.briefing.generate({
            refresh: true,
            markSurfaced: true,
            userText: userText?.trim(),
          });
          await brain.briefing.markPlayed(undefined, {
            offerNews: Boolean(payload.briefing.news?.length),
          });
          if (payload.briefing.news?.length) {
            brain.news.rememberHeadlines(payload.briefing.news);
          }
          return payload.speech;
        } catch (err) {
          console.error("[voice:live] play_daily_briefing failed:", err);
          return "I couldn't put the briefing together just now.";
        }
      },
    }),

    decline_briefing_offer: llm.tool({
      description:
        "Call when the user declines a soft offer for the daily briefing (e.g. 'not now', 'no thanks').",
      parameters: z.object({}),
      execute: async () => {
        if (opts.sessionPolicy?.companion) return COMPANION_BRIEFING_REFUSAL;
        await brain.briefing.markDeclined();
        return brain.briefing.declineAck;
      },
    }),

    list_due_reminders: llm.tool({
      description: "List due daily-briefing reminders the user may want to complete, dismiss, or snooze.",
      parameters: z.object({}),
      execute: async () => {
        const due = await brain.listDueReminders();
        if (!due.length) return "No due reminders right now.";
        return due
          .map((r, i) => {
            const when = r.remindAt ? ` remindAt=${r.remindAt}` : "";
            const status = r.status ? ` status=${r.status}` : "";
            return `[${i + 1}] id=${r.recordId}${when}${status} — ${r.summary}`;
          })
          .join("\n");
      },
    }),

    show_expression: llm.tool({
      description:
        "Drive AlfredBot's face (and later simple body) for this turn. " +
        "Call when affect should change — a smile, frown, wink, nod, tilt, or wave. " +
        "The robot holds the expression for a few seconds, then returns to calm. " +
        "Do not call this on every sentence; only when the expression would actually help.",
      parameters: z.object({
        face: z
          .enum([
            "calm",
            "smile",
            "frown",
            "wink",
            "curious",
            "surprised",
            "empathetic",
            "sad",
            "angry",
          ])
          .describe("Face to show. Use calm to clear."),
        body: z
          .enum(["none", "nod", "tilt", "wave", "shake"])
          .optional()
          .describe("Optional simple body cue. Wave/nod/tilt are recorded now; servos come later."),
        timeoutMs: z
          .number()
          .min(1500)
          .max(20_000)
          .optional()
          .describe("How long to hold before calm. Default 8000."),
      }),
      execute: async ({ face, body, timeoutMs }) => {
        const event = buildExpressionEvent({
          type: face === "calm" ? "clear" : "set",
          face,
          body,
          timeoutMs,
        });
        opts.publishExpression?.(event);
        if (event.type === "clear") return "Expression cleared; face returns to calm.";
        return `Showing ${event.face}${event.body !== "none" ? ` with ${event.body}` : ""}.`;
      },
    }),

    delegate_task: llm.tool({
      description:
        "Delegate an external action. Use category calendar to read or change calendars on this Mac. Put the user's own wording in the task, including the clock time and calendar name, and call again when they answer a question about either. Other categories cover ingest, coding, email, and browser work. Do not use research for deep look-ups the user asked to hear later — acknowledge those; the host starts them separately.",
      parameters: z.object({
        category: z.enum([
          "email",
          "calendar",
          "coding",
          "repository",
          "filesystem",
          "shell",
          "browser",
          "research",
          "computer_use",
          "general",
        ]),
        taskDescription: z.string(),
      }),
      execute: async ({ category, taskDescription }) => {
        const description = taskDescription.trim();
        if (!description) return "Need a task description to delegate.";
        if (category === "research") {
          return (
            "Background research is started by the host, not this tool. " +
            "Acknowledge that you will look into it and keep talking. Do not invent findings."
          );
        }
        try {
          const result = await brain.agents.delegate({
            correlationId: createId("corr"),
            taskDescription: description,
            taskCategory: category as TaskCategory,
            conversationContext: "",
            permissions: ["agent.delegate"],
            requestedOutputFormat: "text",
            confirmationRequired: false,
            timeoutMs: 600_000,
          });
          return result.output || result.error || "Delegation finished with no output.";
        } catch (err) {
          console.error("[voice:live] delegate_task failed:", err);
          return "Delegation failed.";
        }
      },
    }),
  };
  if (!brain.archive) return tools;
  const archive = brain.archive;
  return {
    ...tools,
    search_archive: llm.tool({
      description:
        "Search the local Alexandria archive. Name the records you use. Never state a truth score.",
      parameters: z.object({ query: z.string() }),
      execute: async ({ query }) => archive.search(query),
    }),
    open_archive_record: llm.tool({
      description: "Open one Alexandria record by DID.",
      parameters: z.object({ did: z.string() }),
      execute: async ({ did }) => archive.openRecord(did),
    }),
    archive_neighbors: llm.tool({
      description: "List records connected to an Alexandria record.",
      parameters: z.object({ did: z.string() }),
      execute: async ({ did }) => archive.neighbors(did),
    }),
    ask_archive: llm.tool({
      description:
        "Answer a research question from the Alexandria archive. Name sources. Never give a truth percentage.",
      parameters: z.object({ question: z.string() }),
      execute: async ({ question }) => {
        const speech = await archive.ask(question);
        return speech || "Nothing in the archive matched that.";
      },
    }),
  };
}
