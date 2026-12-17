import React, { useRef, useState } from "react";
import { asTextArea, stub } from "../../../../test-utils/doubles";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Asset } from "../../../../stores/ApiTypes";
import type { Entity } from "@nodetool-ai/protocol";
import {
  findMentionTrigger,
  removeMentionToken,
  useTextareaAssetMention
} from "../useTextareaAssetMention";
import type { AssetMentionMenuProps } from "../../../node_types/editing/promptComposer/AssetMentionMenu";

// Stub the search hook so the picker shows a fixed asset set (no trpc / stores).
const MOCK_ASSETS: Asset[] = [
  stub<Asset>({ id: "a1", name: "fox.png", content_type: "image/png" }),
  stub<Asset>({ id: "a2", name: "wave.wav", content_type: "audio/wav" })
];
const MOCK_ENTITIES = stub<Entity[]>([
  {
    type: "entity",
    id: "e1",
    kind: "character",
    name: "Marta",
    descriptor: "red-haired detective"
  }
]);
const setActiveTab = jest.fn();
const mockUseAssetMentionSearch = jest.fn((..._args: unknown[]) => ({
  activeTab: "saved",
  setActiveTab,
  entities: MOCK_ENTITIES,
  displayedAssets: MOCK_ASSETS,
  handleRename: jest.fn()
}));
jest.mock(
  "../../../node_types/editing/promptComposer/useAssetMentionSearch",
  () => ({
    useAssetMentionSearch: (...args: unknown[]) =>
      mockUseAssetMentionSearch(...args)
  })
);

// Lightweight menu that surfaces the selected index and lets a test click a
// tile. Mirrors the real menu's combined order: entities first, then assets.
jest.mock(
  "../../../node_types/editing/promptComposer/AssetMentionMenu",
  () => ({
    AssetMentionMenu: ({
      entities = [],
      assets,
      selectedIndex,
      onSelect,
      entitiesOnly
    }: AssetMentionMenuProps) => (
      <div data-testid="asset-mention-menu">
        {entitiesOnly && <span data-testid="entities-only" />}
        <span data-testid="selected-index">{selectedIndex}</span>
        {entities.map((entity, index) => (
          <button
            key={entity.id}
            type="button"
            data-testid={`entity-tile-${entity.id}`}
            onClick={() => onSelect(index)}
          >
            {entity.name}
          </button>
        ))}
        {assets.map((asset, index) => (
          <button
            key={asset.id}
            type="button"
            data-testid={`tile-${asset.id}`}
            onClick={() => onSelect(entities.length + index)}
          >
            {asset.name}
          </button>
        ))}
      </div>
    )
  })
);

describe("findMentionTrigger", () => {
  it("matches an @ at the start of the value", () => {
    expect(findMentionTrigger("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findMentionTrigger("@fox", 4)).toEqual({
      start: 0,
      end: 4,
      query: "fox"
    });
  });

  it("matches an @ after whitespace or a newline", () => {
    expect(findMentionTrigger("hello @wo", 9)).toEqual({
      start: 6,
      end: 9,
      query: "wo"
    });
    expect(findMentionTrigger("line1\n@foo", 10)).toEqual({
      start: 6,
      end: 10,
      query: "foo"
    });
  });

  it("ignores an @ glued to a preceding word (e.g. email)", () => {
    expect(findMentionTrigger("user@host", 9)).toBeNull();
    expect(findMentionTrigger("a@b", 3)).toBeNull();
  });

  it("does not match once whitespace follows the @", () => {
    expect(findMentionTrigger("hello @wo world", 15)).toBeNull();
    expect(findMentionTrigger("@foo\nbar", 8)).toBeNull();
  });

  it("uses the last @ before the caret", () => {
    expect(findMentionTrigger("a @b @c", 7)).toEqual({
      start: 5,
      end: 7,
      query: "c"
    });
  });

  it("rejects an over-long query", () => {
    const long = "@" + "x".repeat(65);
    expect(findMentionTrigger(long, long.length)).toBeNull();
  });
});

const Harness: React.FC<{
  onSelectAsset?: (asset: Asset) => void;
  onSelectEntity?: (entity: Entity) => void;
  includeEntities?: boolean;
  projectId?: string;
}> = ({ onSelectAsset, onSelectEntity, includeEntities, projectId }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState("");
  const { mentionMenu, handleKeyDown, isOpen } = useTextareaAssetMention({
    textareaRef: ref,
    value,
    setValue,
    onSelectAsset,
    onSelectEntity,
    includeEntities,
    projectId
  });
  return (
    <>
      <span data-testid="mention-open">{String(isOpen)}</span>
      <textarea
        ref={ref}
        aria-label="prompt"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      {mentionMenu}
    </>
  );
};

describe("removeMentionToken", () => {
  const cut = (value: string, start: number, end: number) => {
    const { head, tail } = removeMentionToken(value, { start, end });
    return head + tail;
  };

  it("drops the space before a token that ends the text", () => {
    expect(cut("according to @no", 13, 16)).toBe("according to");
  });

  it("keeps one space between the words around a mid-sentence token", () => {
    expect(cut("according to @ my notes", 13, 14)).toBe("according to my notes");
  });

  it("drops the space after a token at the start of the text", () => {
    expect(cut("@fox runs", 0, 4)).toBe("runs");
  });

  it("keeps a newline before the token", () => {
    expect(cut("line1\n@foo", 6, 10)).toBe("line1\n");
  });
});

describe("useTextareaAssetMention", () => {
  beforeEach(() => {
    setActiveTab.mockClear();
    mockUseAssetMentionSearch.mockClear();
  });

  it("opens the picker when @ is typed at a word boundary", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} />);
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "@");
    expect(await screen.findByTestId("asset-mention-menu")).toBeInTheDocument();
  });

  it("does not open when @ is glued to a preceding word", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} />);
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "hi@");
    expect(screen.queryByTestId("asset-mention-menu")).not.toBeInTheDocument();
  });

  it("navigates with arrow keys and selects with Enter, stripping the @query", async () => {
    const user = userEvent.setup();
    const onSelectAsset = jest.fn();
    render(<Harness onSelectAsset={onSelectAsset} />);
    const textarea = asTextArea(screen.getByLabelText("prompt"));

    await user.type(textarea, "hi @fo");
    await screen.findByTestId("asset-mention-menu");
    expect(screen.getByTestId("selected-index")).toHaveTextContent("0");

    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId("selected-index")).toHaveTextContent("1");

    await user.keyboard("{Enter}");
    expect(onSelectAsset).toHaveBeenCalledWith(MOCK_ASSETS[1]);
    // The `@fo` trigger text and the space before it are removed.
    await waitFor(() => expect(textarea.value).toBe("hi"));
    expect(screen.queryByTestId("asset-mention-menu")).not.toBeInTheDocument();
  });

  it("leaves a single space when the sentence goes on after a picked asset", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} />);
    const textarea = asTextArea(screen.getByLabelText("prompt"));

    await user.type(textarea, "When is the next meeting, according to @");
    await user.click(await screen.findByTestId("tile-a1"));
    await user.type(textarea, " my notes?");

    expect(textarea.value).toBe(
      "When is the next meeting, according to my notes?"
    );
  });

  it("selects on tile click", async () => {
    const user = userEvent.setup();
    const onSelectAsset = jest.fn();
    render(<Harness onSelectAsset={onSelectAsset} />);
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "@");
    await user.click(await screen.findByTestId("tile-a1"));
    expect(onSelectAsset).toHaveBeenCalledWith(MOCK_ASSETS[0]);
  });

  it("dismisses on Escape without sending, and stays closed on the same @", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} />);
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "@fo");
    await screen.findByTestId("asset-mention-menu");

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("asset-mention-menu")).not.toBeInTheDocument()
    );

    // Typing more of the same mention keeps it dismissed.
    await user.type(textarea, "x");
    expect(screen.queryByTestId("asset-mention-menu")).not.toBeInTheDocument();
  });

  it("dismisses on an outside click", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">outside</button>
        <Harness onSelectAsset={jest.fn()} />
      </>
    );
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "@fo");
    await screen.findByTestId("asset-mention-menu");

    await user.click(screen.getByRole("button", { name: "outside" }));
    await waitFor(() =>
      expect(screen.queryByTestId("asset-mention-menu")).not.toBeInTheDocument()
    );
  });

  it("stays open when clicking inside the picker menu", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} />);
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "@fo");
    const menu = await screen.findByTestId("asset-mention-menu");

    await user.click(menu);
    expect(screen.getByTestId("asset-mention-menu")).toBeInTheDocument();
  });

  it("hides entities unless the host opts in", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} />);

    await user.type(screen.getByLabelText("prompt"), "@");
    await screen.findByTestId("asset-mention-menu");
    expect(screen.queryByTestId("entity-tile-e1")).not.toBeInTheDocument();
  });

  it("selecting an entity inlines its entity:// token in place of the @query", async () => {
    const user = userEvent.setup();
    const onSelectAsset = jest.fn();
    render(<Harness onSelectAsset={onSelectAsset} includeEntities />);
    const textarea = asTextArea(screen.getByLabelText("prompt"));

    await user.type(textarea, "hi @mar");
    await screen.findByTestId("asset-mention-menu");

    // Entities come first in the combined order, so Enter picks Marta.
    await user.keyboard("{Enter}");
    expect(onSelectAsset).not.toHaveBeenCalled();
    await waitFor(() => expect(textarea.value).toBe("hi entity://e1 "));
  });

  it("hands a picked entity to onSelectEntity and writes its name, not a token", async () => {
    const user = userEvent.setup();
    const onSelectEntity = jest.fn();
    render(
      <Harness
        onSelectAsset={jest.fn()}
        onSelectEntity={onSelectEntity}
        includeEntities
      />
    );
    const textarea = asTextArea(screen.getByLabelText("prompt"));

    await user.type(textarea, "hi @mar");
    await screen.findByTestId("asset-mention-menu");
    await user.keyboard("{Enter}");

    expect(onSelectEntity).toHaveBeenCalledWith(MOCK_ENTITIES[0]);
    await waitFor(() => expect(textarea.value).toBe("hi Marta "));
  });

  it("offers entities only when the host takes no assets", async () => {
    const user = userEvent.setup();
    const onSelectEntity = jest.fn();
    render(<Harness onSelectEntity={onSelectEntity} includeEntities />);

    await user.type(screen.getByLabelText("prompt"), "@");
    await screen.findByTestId("asset-mention-menu");
    expect(screen.getByTestId("entities-only")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(onSelectEntity).toHaveBeenCalledWith(MOCK_ENTITIES[0]);
  });

  it("keyboard nav crosses from entities into assets", async () => {
    const user = userEvent.setup();
    const onSelectAsset = jest.fn();
    render(
      <Harness onSelectAsset={onSelectAsset} includeEntities />
    );
    const textarea = screen.getByLabelText("prompt");

    await user.type(textarea, "@");
    await screen.findByTestId("asset-mention-menu");

    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(onSelectAsset).toHaveBeenCalledWith(MOCK_ASSETS[0]);
  });

  it("reports isOpen state and forwards projectId to useAssetMentionSearch", async () => {
    const user = userEvent.setup();
    render(<Harness onSelectAsset={jest.fn()} projectId="proj-home" />);
    expect(screen.getByTestId("mention-open")).toHaveTextContent("false");
    expect(mockUseAssetMentionSearch).toHaveBeenLastCalledWith(
      null,
      undefined,
      undefined,
      true,
      "proj-home"
    );

    const textarea = screen.getByLabelText("prompt");
    await user.type(textarea, "@mar");
    await screen.findByTestId("asset-mention-menu");
    expect(screen.getByTestId("mention-open")).toHaveTextContent("true");
    expect(mockUseAssetMentionSearch).toHaveBeenLastCalledWith(
      "mar",
      undefined,
      undefined,
      true,
      "proj-home"
    );

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByTestId("mention-open")).toHaveTextContent("false")
    );
  });

  it("opens above a bottom composer and clamps left on narrow mobile viewports", async () => {
    const user = userEvent.setup();
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    const rectSpy = jest
      .spyOn(HTMLTextAreaElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        top: 720,
        bottom: 776,
        left: 24,
        right: 366,
        width: 342,
        height: 56,
        x: 24,
        y: 720,
        toJSON: () => ({})
      });

    try {
      render(<Harness onSelectAsset={jest.fn()} includeEntities />);
      await user.type(screen.getByLabelText("prompt"), "@");
      const menu = await screen.findByTestId("asset-mention-menu");
      const wrapper = menu.parentElement as HTMLElement;
      expect(wrapper.style.position).toBe("fixed");
      expect(wrapper.style.top).toBe("");
      expect(parseInt(wrapper.style.bottom, 10)).toBeGreaterThan(0);
      // 380px menu width + left must stay within the 390px viewport.
      const left = parseInt(wrapper.style.left, 10);
      expect(left).toBeGreaterThanOrEqual(4);
      expect(left + 380).toBeLessThanOrEqual(390);
    } finally {
      rectSpy.mockRestore();
      Object.defineProperty(window, "innerWidth", {
        value: originalWidth,
        configurable: true
      });
      Object.defineProperty(window, "innerHeight", {
        value: originalHeight,
        configurable: true
      });
    }
  });
});
