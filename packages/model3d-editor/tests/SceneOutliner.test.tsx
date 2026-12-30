// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "./TestProviders.js";
import SceneOutliner from "../src/SceneOutliner.js";
import type { SceneTreeNode } from "../src/sceneTree.js";

describe("SceneOutliner", () => {
  it("selects a row by keyboard and keeps visibility action independent", async () => {
    const object = new THREE.Object3D();
    object.name = "Cube";
    const onSelect = vi.fn();
    const onToggleVisible = vi.fn();
    render(
      <TestProviders>
        <SceneOutliner
          nodes={[
            {
              uuid: object.uuid,
              name: object.name,
              type: "Mesh",
              visible: true,
              depth: 0,
              object,
              children: []
            }
          ]}
          selectedUuid={null}
          onSelect={onSelect}
          onToggleVisible={onToggleVisible}
        />
      </TestProviders>
    );

    const row = screen.getByRole("treeitem", { name: "Cube (Mesh)" });
    row.focus();
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith(object.uuid);

    await userEvent.click(screen.getByRole("button", { name: "Hide object" }));
    expect(onToggleVisible).toHaveBeenCalledWith(object.uuid);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

const node = (
  name: string,
  children: SceneTreeNode[] = [],
  depth = 0
): SceneTreeNode => {
  const object = new THREE.Object3D();
  object.name = name;
  return {
    uuid: object.uuid,
    name,
    type: "Mesh",
    visible: true,
    depth,
    object,
    children
  };
};

const renderOutliner = (
  nodes: SceneTreeNode[],
  props: Partial<React.ComponentProps<typeof SceneOutliner>> = {}
) =>
  render(
    <TestProviders>
      <SceneOutliner
        nodes={nodes}
        selectedUuid={null}
        onSelect={vi.fn()}
        onToggleVisible={vi.fn()}
        {...props}
      />
    </TestProviders>
  );

describe("SceneOutliner editing", () => {
  it("filters rows by name and keeps the ancestors of a match", async () => {
    const crate = node("Crate", [], 1);
    const props = node("Props", [crate]);
    renderOutliner([props, node("Pillar")]);

    await userEvent.type(
      screen.getByRole("textbox", { name: "Filter scene objects" }),
      "cra"
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("treeitem", { name: "Pillar (Mesh)" })
      ).toBeNull()
    );
    expect(
      screen.getByRole("treeitem", { name: "Props (Mesh)" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("treeitem", { name: "Crate (Mesh)" })
    ).toBeInTheDocument();
  });

  it("lets Tab reach the first row when nothing is selected", () => {
    renderOutliner([node("Crate"), node("Pillar")]);
    expect(
      screen.getByRole("treeitem", { name: "Crate (Mesh)" })
    ).toHaveAttribute("tabindex", "0");
    expect(
      screen.getByRole("treeitem", { name: "Pillar (Mesh)" })
    ).toHaveAttribute("tabindex", "-1");
  });

  it("keeps the eye buttons out of the tab order and exposes the tree depth", () => {
    const crate = node("Crate", [], 1);
    renderOutliner([node("Props", [crate]), node("Pillar")]);
    for (const button of screen.getAllByRole("button", {
      name: "Hide object"
    })) {
      expect(button).toHaveAttribute("tabindex", "-1");
    }
    expect(
      screen.getByRole("treeitem", { name: "Props (Mesh)" })
    ).toHaveAttribute("aria-level", "1");
    expect(
      screen.getByRole("treeitem", { name: "Crate (Mesh)" })
    ).toHaveAttribute("aria-level", "2");
  });

  it("collapses a parent with the left arrow key", async () => {
    const crate = node("Crate", [], 1);
    const props = node("Props", [crate]);
    renderOutliner([props]);

    const parent = screen.getByRole("treeitem", { name: "Props (Mesh)" });
    expect(parent).toHaveAttribute("aria-expanded", "true");
    parent.focus();
    await userEvent.keyboard("{ArrowLeft}");

    expect(parent).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("treeitem", { name: "Crate (Mesh)" })).toBeNull();
  });

  it("renames a row on double-click", async () => {
    const cube = node("Cube");
    const onRename = vi.fn();
    renderOutliner([cube], { onRename });

    await userEvent.dblClick(
      screen.getByRole("treeitem", { name: "Cube (Mesh)" })
    );
    const input = screen.getByRole("textbox", { name: "Rename Cube" });
    await userEvent.clear(input);
    await userEvent.type(input, "Hero{Enter}");

    expect(onRename).toHaveBeenCalledWith(cube.uuid, "Hero");
  });

  it("runs context menu actions on the row that was right-clicked", async () => {
    const cube = node("Cube");
    const onAction = vi.fn();
    const onSelect = vi.fn();
    renderOutliner([cube], { onAction, onSelect });

    fireEvent.contextMenu(
      screen.getByRole("treeitem", { name: "Cube (Mesh)" })
    );
    await userEvent.click(await screen.findByText("Duplicate"));

    expect(onSelect).toHaveBeenCalledWith(cube.uuid);
    expect(onAction).toHaveBeenCalledWith("duplicate", cube.uuid);
  });
});

afterEach(cleanup);
