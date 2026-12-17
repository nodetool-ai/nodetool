/**
 * @jest-environment jsdom
 */
import { PROJECT_GLYPH } from "../../projects/projectIdentity";
import {
  PROJECT_HOME_GLYPH,
  TYPE_COLOR,
  TYPE_GLYPH,
  tabDisplayTitle
} from "../tabTypeIdentity";

describe("tabDisplayTitle", () => {
  it("labels the project overview tab with the project name", () => {
    expect(
      tabDisplayTitle({ type: "project", title: "Marketing recipes" })
    ).toBe("Marketing recipes");
  });

  it("labels the editor landing surface Home", () => {
    expect(
      tabDisplayTitle({ type: "project-new", title: "Editor home" })
    ).toBe("Home");
  });

  it("keeps document tab titles unchanged", () => {
    expect(
      tabDisplayTitle({ type: "timeline", title: "The Next Tide" })
    ).toBe("The Next Tide");
    expect(
      tabDisplayTitle({ type: "entity", title: "Mara" })
    ).toBe("Mara");
  });
});

describe("tabDisplayTitle with a translation", () => {
  const translate = (key: string): string => `zh:${key}`;

  it("translates a page tab that keeps its default title", () => {
    expect(
      tabDisplayTitle({ type: "page", ref: "settings", title: "Settings" }, translate)
    ).toBe("zh:i18n-next51.page.titles.settings");
    expect(
      tabDisplayTitle({ type: "page", ref: "models", title: "Model manager" }, translate)
    ).toBe("zh:i18n-next51.page.titles.models");
    expect(
      tabDisplayTitle({ type: "page", ref: "assets", title: "Library" }, translate)
    ).toBe("zh:i18n-cont-panels-12.left.library");
    expect(
      tabDisplayTitle({ type: "page", ref: "assets", title: "Assets" }, translate)
    ).toBe("zh:i18n-cont-panels-12.left.library");
    expect(
      tabDisplayTitle(
        { type: "page", ref: "documents", title: "Documents" },
        translate
      )
    ).toBe("zh:i18n-next51.page.titles.documents");
    expect(
      tabDisplayTitle({ type: "page", ref: "apps", title: "Apps" }, translate)
    ).toBe("zh:i18n-next51.page.titles.apps");
    expect(
      tabDisplayTitle(
        { type: "page", ref: "workflows", title: "Workflows" },
        translate
      )
    ).toBe("zh:i18n-next51.page.titles.workflows");
    expect(
      tabDisplayTitle(
        { type: "page", ref: "examples", title: "Examples" },
        translate
      )
    ).toBe("zh:i18n-next51.page.titles.examples");
    expect(
      tabDisplayTitle(
        { type: "page", ref: "examples", title: "Tools" },
        translate
      )
    ).toBe("zh:i18n-next51.page.titles.examples");
  });

  it("translates the Home tab and an unnamed conversation", () => {
    expect(
      tabDisplayTitle({ type: "project-new", title: "Editor home" }, translate)
    ).toBe("zh:pass3_32.projects.home.homeTab");
    expect(
      tabDisplayTitle({ type: "chat", ref: "t1", title: "New conversation" }, translate)
    ).toBe("zh:i18n-next5.conversation.newConversation");
  });

  it("shows a title the user typed as stored", () => {
    expect(
      tabDisplayTitle({ type: "chat", ref: "t1", title: "月饼海报" }, translate)
    ).toBe("月饼海报");
    expect(
      tabDisplayTitle({ type: "page", ref: "settings", title: "我的设置" }, translate)
    ).toBe("我的设置");
  });
});

describe("TYPE_GLYPH", () => {
  it("does not reuse the project diamond on the Home tab", () => {
    expect(TYPE_GLYPH.project).toBe(PROJECT_HOME_GLYPH);
    expect(TYPE_GLYPH.project).not.toBe(PROJECT_GLYPH);
    expect(TYPE_GLYPH["project-list"]).toBe(PROJECT_GLYPH);
  });

  it("provides a glyph and color for reference tabs", () => {
    expect(TYPE_GLYPH.entity).toBeTruthy();
    expect(TYPE_COLOR.entity).toBeTruthy();
  });
});
