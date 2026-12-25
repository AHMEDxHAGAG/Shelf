import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectMenu } from "../src/ui/SelectMenu";

const options = [{ value: "one", label: "One" }, { value: "two", label: "Two" }];
let rect = { x: 940, y: 690, left: 940, top: 690, right: 1010, bottom: 730, width: 70, height: 40, toJSON() {} };

beforeEach(() => {
  rect = { ...rect, x: 940, y: 690, left: 940, top: 690, right: 1010, bottom: 730, width: 70, height: 40 };
  vi.stubGlobal("innerWidth", 1024);
  vi.stubGlobal("innerHeight", 768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => rect);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(240);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("SelectMenu viewport placement", () => {
  it("opens upward and clamps its right edge when the trigger is near the bottom-right corner", async () => {
    render(<SelectMenu value="one" options={options} onChange={vi.fn()} aria-label="Edition" />);
    fireEvent.click(screen.getByRole("combobox"));
    const menu = screen.getByRole("listbox");
    expect(menu).toHaveStyle({ position: "fixed", top: "484px", left: "776px", width: "240px" });
    await waitFor(() => expect(screen.getByRole("option", { name: "One" })).toHaveFocus());
  });

  it("repositions on viewport changes while preserving selection and keyboard behavior", () => {
    const onChange = vi.fn();
    render(<SelectMenu value="one" options={options} onChange={onChange} aria-label="Edition" />);
    fireEvent.click(screen.getByRole("combobox"));
    rect = { ...rect, x: 10, y: 20, left: 10, top: 20, right: 110, bottom: 60, width: 100 };
    fireEvent.resize(window);
    expect(screen.getByRole("listbox")).toHaveStyle({ top: "66px", left: "10px" });
    fireEvent.keyDown(screen.getByRole("option", { name: "One" }), { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Two" })).toHaveFocus();
    fireEvent.click(screen.getByRole("option", { name: "Two" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("two");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveFocus();
  });
});
