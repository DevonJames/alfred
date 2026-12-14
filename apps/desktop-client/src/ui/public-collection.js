/**
 * Read-only public collection — notes list + Graph (Beta) visualizer.
 */
(() => {
  const meta = window.ALFRED_PUBLIC_COLLECTION || {};
  const state = {
    raw: null,
    notes: [],
    view: "notes",
    focusId: null,
  };

  const elStats = document.getElementById("stats");
  const elDetail = document.getElementById("detail");
  const elDetailBody = document.getElementById("detail-body");
  const elDescription = document.getElementById("description");
  const elNotesList = document.getElementById("notes-list");
  const elNotesArticle = document.getElementById("notes-article");
  const elViews = document.getElementById("views");

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function firstParagraph(text) {
    return String(text || "")
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .find(Boolean) || "";
  }

  function notesFromNodes(nodes) {
    return (nodes || [])
      .filter((n) => String(n.type || "").trim() === "Episode")
      .map((n) => ({
        id: n.id,
        title: n.label || "Audio note",
        summary: firstParagraph(n.text),
        expandedSummary: null,
        takeaways: [],
        expandedTakeaways: [],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        location: null,
        transcript: "",
        durationSeconds: null,
        createdAt: "",
        photos: [],
      }));
  }

  function formatDuration(seconds) {
    if (seconds == null || !Number.isFinite(Number(seconds))) return "";
    const total = Math.max(0, Math.round(Number(seconds)));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    return `${minutes}:${String(secs).padStart(2, "0")}`;
  }

  function formatWhen(iso) {
    const date = new Date(iso);
    if (!iso || Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }

  function noteMeta(note) {
    return [formatDuration(note.durationSeconds), note.location, formatWhen(note.createdAt)].filter(Boolean).join(" · ");
  }

  function noteById(id) {
    return state.notes.find((n) => n.id === id) || null;
  }

  function canBriefNote(note) {
    return Boolean((note.summary || "").trim() || (note.takeaways || []).length);
  }

  function listItems(values) {
    if (!values?.length) return "";
    return `<ul class="stack">${values.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  }

  function section(title, html) {
    if (!html) return "";
    return `<h3 class="section">${escapeHtml(title)}</h3>${html}`;
  }

  function renderNotes() {
    if (!elNotesList) return;
    if (!state.notes.length) {
      elNotesList.innerHTML = `<li class="empty-list"><p class="meta">No audio notes in this collection.</p></li>`;
      return;
    }
    elNotesList.innerHTML = state.notes
      .map((note) => {
        const metaLine = noteMeta(note);
        const summary = note.expandedSummary || note.summary || "";
        const canBrief = canBriefNote(note);
        return `<li>
          <article class="note-card" data-id="${escapeHtml(note.id)}">
            <button type="button" class="note-open" data-id="${escapeHtml(note.id)}">
              <h2>${escapeHtml(note.title)}</h2>
              ${metaLine ? `<p class="meta">${escapeHtml(metaLine)}</p>` : ""}
              ${summary ? `<p class="sum">${escapeHtml(summary)}</p>` : ""}
              ${stillsHtml(note, { thumbs: true })}
            </button>
            <div class="brief-row">
              <button type="button" class="brief-me" data-brief-id="${escapeHtml(note.id)}" ${canBrief ? "" : "disabled"}>Brief Me</button>
              <span class="brief-status"></span>
            </div>
            <audio class="brief-player" controls hidden></audio>
          </article>
        </li>`;
      })
      .join("");
    elNotesList.querySelectorAll(".note-open").forEach((btn) => {
      btn.addEventListener("click", () => selectNote(btn.getAttribute("data-id")));
    });
    elNotesList.querySelectorAll(".brief-me").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const note = noteById(btn.getAttribute("data-brief-id"));
        if (note) briefPublicNote(note, btn.closest(".note-card") || btn.parentElement);
      });
    });
    if (elStats) {
      const n = state.notes.length;
      elStats.textContent = `${n} audio note${n === 1 ? "" : "s"}`;
    }
  }

  function setView(view) {
    state.view = view === "graph" ? "graph" : "notes";
    document.body.classList.toggle("view-notes", state.view === "notes");
    document.body.classList.toggle("view-graph", state.view === "graph");
    elViews?.querySelectorAll("button[data-view]").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute("data-view") === state.view);
    });
    if (state.view === "notes") {
      renderNotes();
      if (state.focusId && noteById(state.focusId)) openNote(state.focusId);
      else closeNote();
    } else {
      document.body.classList.remove("reading-note");
      window.AlfredGraphBeta?.show?.();
    }
  }

  function photoUrl(note, photo) {
    if (photo?.id && note?.id) return `${noteApiBase(note.id)}/photos/${encodeURIComponent(photo.id)}`;
    const url = String(photo?.url || "");
    const tail = url.match(/\/notes\/[^/]+\/photos\/[^/?]+/);
    if (tail) return `${collectionBase()}${tail[0]}`;
    if (url && !url.startsWith("/api/")) return url;
    return "";
  }

  function stillsHtml(note, opts = {}) {
    const stills = (note.photos || []).filter((photo) => photo.id || photo.url);
    if (!stills.length) return "";
    const figures = stills
      .map((photo) => {
        const src = photoUrl(note, photo);
        if (!src) return "";
        return `<li><img src="${escapeHtml(src)}" alt="${escapeHtml(photo.filename || "Still")}" /></li>`;
      })
      .filter(Boolean)
      .join("");
    if (!figures) return "";
    return `<ul class="stills${opts.thumbs ? " thumbs" : ""}">${figures}</ul>`;
  }

  function noteSections(note) {
    const takeaways = note.expandedTakeaways?.length ? note.expandedTakeaways : note.takeaways;
    const summary = note.expandedSummary || note.summary || "";
    const nextSteps = (note.nextSteps || [])
      .map((step) => [step.text, step.assignee, step.dueDate].filter(Boolean).join(" · "))
      .filter(Boolean);
    const stills = stillsHtml(note);
    return [
      summary ? `<p class="body">${escapeHtml(summary)}</p>` : "",
      stills ? section("Stills", stills) : "",
      section("Key takeaways", listItems(takeaways)),
      section("Action items", listItems(nextSteps)),
      section("Open questions", listItems(note.openQuestions)),
      section("Place", note.location ? `<p class="body">${escapeHtml(note.location)}</p>` : ""),
      section("Attendees", listItems(note.attendees)),
    ].join("");
  }

  function renderNoteDetail(note) {
    if (!elDetailBody) return;
    const showing = window.AlfredGraphBeta?.egoId?.() === note.id;
    elDetailBody.innerHTML = [
      `<div class="meta">Audio note</div>`,
      `<h2>${escapeHtml(note.title)}</h2>`,
      noteMeta(note) ? `<p class="meta">${escapeHtml(noteMeta(note))}</p>` : "",
      `<div class="detail-actions">
        <button type="button" id="btn-ego">${showing ? "Show full graph" : "Show connections"}</button>
      </div>`,
      noteSections(note),
    ].join("");
    document.getElementById("btn-ego")?.addEventListener("click", () => {
      window.AlfredGraphBeta?.toggleConnections?.(note.id);
    });
  }

  function collectionBase() {
    return String(location.pathname || "").replace(/\/$/, "");
  }

  function noteApiBase(noteId) {
    return `${collectionBase()}/notes/${encodeURIComponent(noteId)}`;
  }

  function closeNote() {
    state.focusId = null;
    document.body.classList.remove("reading-note");
    if (elNotesArticle) elNotesArticle.innerHTML = "";
    if (location.hash.startsWith("#note=")) history.replaceState(null, "", location.pathname + location.search);
  }

  function renderNoteArticle(note) {
    if (!elNotesArticle) return;
    const canBrief = canBriefNote(note);
    elNotesArticle.innerHTML = [
      `<button type="button" class="back" id="notes-back">← All notes</button>`,
      `<h2>${escapeHtml(note.title)}</h2>`,
      noteMeta(note) ? `<p class="meta">${escapeHtml(noteMeta(note))}</p>` : "",
      `<div class="brief-row">
        <button type="button" class="brief-me" id="note-brief-me" ${canBrief ? "" : "disabled"}>Brief Me</button>
        <span class="brief-status" id="note-brief-status"></span>
      </div>
      <audio id="note-brief-player" class="brief-player" controls hidden></audio>`,
      noteSections(note),
    ].join("");
    document.getElementById("notes-back")?.addEventListener("click", () => {
      closeNote();
    });
    document.getElementById("note-brief-me")?.addEventListener("click", () => briefPublicNote(note, elNotesArticle));
  }

  function stopOtherBriefings(keep) {
    document.querySelectorAll("audio.brief-player").forEach((audio) => {
      if (audio === keep) return;
      audio.pause();
    });
  }

  async function briefPublicNote(note, root) {
    const scope = root || document;
    const btn = scope.querySelector(".brief-me");
    const status = scope.querySelector(".brief-status");
    const player = scope.querySelector("audio.brief-player") || scope.querySelector("audio");
    if (!btn || !player) return;
    btn.disabled = true;
    if (status) {
      status.classList.remove("err");
      status.textContent = "Writing a spoken briefing…";
    }
    try {
      const res = await fetch(`${noteApiBase(note.id)}/brief-me`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Brief Me failed (${res.status})`);
      const brief = data.brief || {};
      if (!brief.hash) throw new Error(data.error || "Brief Me did not return audio.");
      if (player.dataset.blobUrl) URL.revokeObjectURL(player.dataset.blobUrl);
      player.src = `${noteApiBase(note.id)}/brief-me/audio?hash=${encodeURIComponent(brief.hash)}`;
      player.hidden = false;
      stopOtherBriefings(player);
      try {
        await player.play();
        if (status) status.textContent = "Playing briefing";
      } catch {
        if (status) status.textContent = "Briefing is ready — press play.";
      }
    } catch (err) {
      if (status) {
        status.classList.add("err");
        status.textContent = err.message || String(err);
      }
    } finally {
      btn.disabled = false;
    }
  }

  function openNote(id) {
    const note = noteById(id);
    if (!note) return;
    state.focusId = id;
    document.body.classList.add("reading-note");
    renderNoteArticle(note);
    const hash = `#note=${encodeURIComponent(id)}`;
    if (location.hash !== hash) history.replaceState(null, "", hash);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function selectNote(id) {
    const note = noteById(id);
    if (!note) return;
    state.focusId = id;
    if (state.view === "notes") {
      elDetail?.classList.remove("open");
      openNote(id);
      return;
    }
    elDetail?.classList.add("open");
    renderNoteDetail(note);
  }

  window.AlfredPublicCollection = {
    onGraphNodeClick(id) {
      const note = noteById(id);
      if (!note) return false;
      selectNote(id);
      return true;
    },
  };

  elViews?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-view]");
    if (!btn) return;
    setView(btn.getAttribute("data-view"));
  });
  document.getElementById("detail-close")?.addEventListener("click", () => {
    elDetail?.classList.remove("open");
    state.focusId = null;
    window.AlfredGraphBeta?.paint?.();
  });

  window.addEventListener("resize", () => {
    if (state.view === "graph") window.AlfredGraphBeta?.resize?.();
  });

  const dataUrl = `/public/@${encodeURIComponent(meta.handle || "devon")}/${encodeURIComponent(meta.slug || "")}/data`;
  fetch(dataUrl)
    .then((res) => {
      if (!res.ok) throw new Error("Collection not found");
      return res.json();
    })
    .then((data) => {
      state.raw = data;
      state.notes = Array.isArray(data.notes) && data.notes.length
        ? data.notes
        : notesFromNodes(data.nodes);
      if (elDescription) elDescription.textContent = data.description || "";
      window.AlfredGraphBeta?.setData?.(data);
      const fromHash = decodeURIComponent((location.hash.match(/^#note=(.+)$/) || [])[1] || "");
      if (fromHash && noteById(fromHash)) state.focusId = fromHash;
      setView(state.notes.length ? "notes" : "graph");
    })
    .catch((err) => {
      if (elStats) elStats.textContent = err.message || String(err);
    });
})();
