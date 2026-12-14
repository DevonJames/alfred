import type { HistoryDrawer, HistorySummary } from "./history-drawer.js";

type ProjectRow = { id: string; name: string };

/** Project folders for dark-basic chat. Chats are listed under the project they belong to. */
export class ProjectSidebar {
  private projects: ProjectRow[] = [];
  private selectedId: string | null = null;
  private openIds = new Set<string>([""]);

  constructor(
    private readonly listEl: HTMLElement,
    private readonly apiPath: (path: string) => string,
    private readonly history: HistoryDrawer,
    private readonly onSelectFolder: (projectId: string | null) => void,
  ) {
    this.listEl.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      const chat = target.closest<HTMLButtonElement>("[data-chat-id]");
      if (chat?.dataset.chatId) {
        void this.history.resume(chat.dataset.chatId);
        const projectId = chat.dataset.projectId || null;
        this.selectedId = projectId;
        this.onSelectFolder(projectId);
        this.render();
        return;
      }
      const folder = target.closest<HTMLButtonElement>("[data-folder-id]");
      if (!folder) return;
      const id = folder.dataset.folderId ?? "";
      if (this.openIds.has(id)) this.openIds.delete(id);
      else this.openIds.add(id);
      this.selectedId = id || null;
      this.render();
    });
  }

  selectedProjectId(): string | null {
    return this.selectedId;
  }

  async load(): Promise<void> {
    try {
      const res = await fetch(this.apiPath("/settings/memory/state"));
      if (res.ok) {
        const data = (await res.json()) as { projects?: ProjectRow[] };
        this.projects = data.projects ?? [];
      }
    } catch {
      /* folders still show No project */
    }
    await this.history.refresh();
    this.render();
  }

  render(): void {
    const chats = this.history.getItems();
    const folders: ProjectRow[] = [...this.projects, { id: "", name: "No project" }];
    this.listEl.replaceChildren();
    for (const folder of folders) {
      const block = document.createElement("section");
      block.className = "project-folder";
      if ((folder.id || null) === this.selectedId) block.classList.add("is-selected");
      const owned = chats.filter((chat) => (chat.projectId || "") === folder.id);
      const open = this.openIds.has(folder.id);
      const head = document.createElement("button");
      head.type = "button";
      head.className = "project-folder-name";
      head.dataset.folderId = folder.id;
      head.textContent = `${open ? "▾" : "▸"} ${folder.name}`;
      block.append(head);
      if (open) {
        const list = document.createElement("div");
        list.className = "project-chats";
        if (!owned.length) {
          const empty = document.createElement("p");
          empty.className = "project-empty";
          empty.textContent = "No chats";
          list.append(empty);
        }
        for (const chat of owned) list.append(this.chatButton(chat));
        block.append(list);
      }
      this.listEl.append(block);
    }
  }

  private chatButton(chat: HistorySummary): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "project-chat";
    btn.dataset.chatId = chat.id;
    btn.dataset.projectId = chat.projectId || "";
    if (chat.id === this.history.getActiveId()) btn.classList.add("is-active");
    btn.textContent = chat.title || "New conversation";
    return btn;
  }
}
