import { describe, expect, it } from "vitest";
import { modelUrlId, normalizeOmlxModels, normalizeOmlxTasks, thinkingForModel } from "./omlx.js";

describe("oMLX model records", () => {
  it("reads the admin list", () => {
    const models = normalizeOmlxModels({
      models: [
        { id: "Qwen3.6-35B-A3B-4bit", display_name: "mlx-community/Qwen3.6-35B-A3B-4bit", loaded: true, estimated_size: 20 },
        { model_id: "Qwen3.8-27B-4bit", state: "loaded", size: 16 },
      ],
    });
    expect(models.map((model) => model.loaded)).toEqual([true, true]);
    expect(models[0]?.name).toBe("mlx-community/Qwen3.6-35B-A3B-4bit");
    expect(models[0]?.bytes).toBe(20);
  });

  it("reads an OpenAI model list", () => {
    const models = normalizeOmlxModels({ data: [{ id: "Qwen3.6-35B-A3B-4bit" }] });
    expect(models).toEqual([{ id: "Qwen3.6-35B-A3B-4bit", name: "Qwen3.6-35B-A3B-4bit", loaded: false, bytes: 0 }]);
  });

  it("turns download tasks into progress", () => {
    const tasks = normalizeOmlxTasks({
      tasks: [{ task_id: "t1", repo_id: "mlx-community/Qwen3.6-35B-A3B-4bit", status: "downloading", downloaded: 5, total: 10 }],
    });
    expect(tasks[0]).toMatchObject({ id: "t1", status: "running", progress: 0.5 });
  });

  it("keeps the fast model from thinking and lets the 27B think", () => {
    expect(thinkingForModel("Qwen3.6-35B-A3B-4bit").enable_thinking).toBe(false);
    expect(thinkingForModel("mlx-community/Qwen3.8-27B-4bit")).toEqual({
      enable_thinking: true,
      reasoning_effort: "medium",
    });
  });

  it("encodes a repo id without losing the slash", () => {
    expect(modelUrlId("mlx-community/Qwen3.8-27B-4bit")).toBe("mlx-community/Qwen3.8-27B-4bit");
  });
});
