import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";

describe("Spark Remote UI", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
  });

  it("opens in demo mode and shows sessions", async () => {
    render(<App />);
    expect(await screen.findByText(/Demo Mode is interactive/)).toBeInTheDocument();
    expect(screen.getAllByText("spark-remote").length).toBeGreaterThan(0);
  });

  it("opens settings with health status", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByLabelText("Open settings"));
    expect(screen.getByText("Bridge URL")).toBeInTheDocument();
    expect(screen.getAllByText("OpenCode").length).toBeGreaterThan(0);
  });

  it("lists demo skills and inserts a mention into chat", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Skills" }));
    expect(await screen.findByText("DGX Health")).toBeInTheDocument();
    expect(screen.getAllByText("Remote catalog").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Insert @dgx-health" }));
    expect(screen.getByPlaceholderText("Message the agent")).toHaveValue("@dgx-health");
  });

  it("creates, pauses, and deletes a demo automation", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Automations" }));
    expect(await screen.findByText("Nightly typecheck")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New Automation" }));
    await user.type(screen.getByPlaceholderText("Nightly typecheck"), "Hourly health");
    await user.selectOptions(screen.getByLabelText("Schedule type"), "interval");
    await user.clear(screen.getByPlaceholderText("1 hour"));
    await user.type(screen.getByPlaceholderText("1 hour"), "1 hour");
    await user.type(screen.getByPlaceholderText("Summarize overnight session results"), "Check bridge health");
    await user.click(screen.getByRole("button", { name: "Create automation" }));
    expect(await screen.findByText("Hourly health")).toBeInTheDocument();
    const card = screen.getByText("Hourly health").closest("article");
    expect(card).toBeTruthy();
    await user.click(card!.querySelector("button.ghost") as HTMLButtonElement);
    expect(card).toHaveTextContent("paused");
    await user.click(card!.querySelector("button.danger") as HTMLButtonElement);
    expect(screen.queryByText("Hourly health")).not.toBeInTheDocument();
  });

  it("runs a demo turn through an approval card", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    await user.type(screen.getByPlaceholderText("Message the agent"), "Add a health endpoint");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Approve")).toBeInTheDocument(), { timeout: 8000 });
    expect(screen.getByText("npm test")).toBeInTheDocument();
    await user.click(screen.getByText("Approve"));
    await waitFor(() => expect(screen.getAllByText("Completed").length).toBeGreaterThan(0), { timeout: 8000 });
  });
});
