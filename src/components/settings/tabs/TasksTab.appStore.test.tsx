import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/constants/appStore", () => ({ IS_APP_STORE: true }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { TasksTab } from "./TasksTab";

it("offers only the todo apps the App Store sandbox can reach", () => {
  render(<TasksTab />);
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  expect(screen.getByRole("switch", { name: "Apple Reminders" })).toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: "Things" })).not.toBeInTheDocument();
});
