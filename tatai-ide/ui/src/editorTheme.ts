import type { BeforeMount } from "@monaco-editor/react";

/** Editor colours that match the rest of the app (surfaces and violet accent). */
export const defineTataiTheme: BeforeMount = (monaco) => {
  monaco.editor.defineTheme("tatai", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6b6b7b", fontStyle: "italic" },
      { token: "keyword", foreground: "b8a6ff" },
      { token: "string", foreground: "9ae6b4" },
      { token: "number", foreground: "f6ad7b" },
      { token: "type", foreground: "7dd3fc" },
    ],
    colors: {
      "editor.background": "#17171b",
      "editor.foreground": "#ececf1",
      "editorLineNumber.foreground": "#4b4b57",
      "editorLineNumber.activeForeground": "#b8a6ff",
      "editor.lineHighlightBackground": "#1f1f24",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#7c5cff55",
      "editor.inactiveSelectionBackground": "#7c5cff2a",
      "editorCursor.foreground": "#b8a6ff",
      "editorIndentGuide.background1": "#26262c",
      "editorIndentGuide.activeBackground1": "#3a3a44",
      "editorWidget.background": "#1f1f24",
      "editorWidget.border": "#2e2e36",
      "editorSuggestWidget.selectedBackground": "#7c5cff33",
      "editorStickyScroll.background": "#17171b",
      "scrollbarSlider.background": "#ffffff14",
      "scrollbarSlider.hoverBackground": "#ffffff24",
      "diffEditor.insertedTextBackground": "#34d39922",
      "diffEditor.removedTextBackground": "#f8717122",
      "minimap.background": "#17171b",
    },
  });
};
