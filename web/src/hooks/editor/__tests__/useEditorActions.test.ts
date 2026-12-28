import { renderHook, act } from "@testing-library/react";
import { useState } from "react";
import { useEditorActions } from "../useEditorActions";

type EditorActionParams = Parameters<typeof useEditorActions>[0];

function setup() {
  const undo = jest.fn();
  const redo = jest.fn();
  const format = jest.fn();
  const find = jest.fn((_term: string) => ({
    totalMatches: 3,
    currentMatch: 1
  }));
  const replace = jest.fn();
  const navigate = jest.fn((dir: "next" | "previous") => ({
    totalMatches: 3,
    currentMatch: dir === "next" ? 2 : 1
  }));

  const undoFnRef: EditorActionParams["undoFnRef"] = { current: undo };
  const redoFnRef: EditorActionParams["redoFnRef"] = { current: redo };
  const formatCodeBlockFnRef: EditorActionParams["formatCodeBlockFnRef"] = {
    current: format
  };
  const findFnRef: EditorActionParams["findFnRef"] = { current: find };
  const replaceFnRef: EditorActionParams["replaceFnRef"] = {
    current: replace
  };
  const navigateFnRef: EditorActionParams["navigateFnRef"] = {
    current: navigate
  };

  return {
    undo,
    redo,
    format,
    find,
    replace,
    navigate,
    undoFnRef,
    redoFnRef,
    formatCodeBlockFnRef,
    findFnRef,
    replaceFnRef,
    navigateFnRef
  };
}

describe("useEditorActions", () => {
  test("invokes editor action callbacks and updates search results", () => {
    const helpers = setup();
    const { result } = renderHook(() => {
      const [wrap, setWrap] = useState(true);
      const [visible, setVisible] = useState(false);
      const [results, setResults] = useState({
        totalMatches: 0,
        currentMatch: 0
      });
      return {
        state: { wrap, visible, results },
        actions: useEditorActions({
          setWordWrapEnabled: setWrap,
          setFindReplaceVisible: setVisible,
          setSearchResults: setResults,
          undoFnRef: helpers.undoFnRef,
          redoFnRef: helpers.redoFnRef,
          formatCodeBlockFnRef: helpers.formatCodeBlockFnRef,
          findFnRef: helpers.findFnRef,
          replaceFnRef: helpers.replaceFnRef,
          navigateFnRef: helpers.navigateFnRef
        })
      };
    });

    act(() => {
      result.current.actions.handleUndo();
      result.current.actions.handleRedo();
      result.current.actions.handleFormatCodeBlock();
      result.current.actions.handleToggleWordWrap();
      result.current.actions.handleToggleFind();
      result.current.actions.handleFind("foo");
      result.current.actions.handleReplace("a", "b", true);
      result.current.actions.handleNavigateNext();
      result.current.actions.handleNavigatePrevious();
    });

    expect(helpers.undo).toHaveBeenCalled();
    expect(helpers.redo).toHaveBeenCalled();
    expect(helpers.format).toHaveBeenCalled();
    expect(helpers.find).toHaveBeenCalledWith("foo");
    expect(helpers.replace).toHaveBeenCalledWith("a", "b", true);
    expect(helpers.navigate).toHaveBeenCalledWith("next");
    expect(helpers.navigate).toHaveBeenCalledWith("previous");
    expect(result.current.state.results.totalMatches).toBe(3);
  });
});





