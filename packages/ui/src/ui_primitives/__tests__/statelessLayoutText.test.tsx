// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeNodetool, ThemeRoot } from "../../index.js";
import { Box } from "../Box.js";
import { FlexRow } from "../FlexRow.js";
import { FlexColumn } from "../FlexColumn.js";
import { Stack } from "../Stack.js";
import { Text } from "../Text.js";
import { Label } from "../Label.js";
import { Caption } from "../Caption.js";
import { Divider } from "../Divider.js";
import { SPACING } from "../spacing.js";

afterEach(cleanup);

const expectNoMuiClass = (el: Element | null) => {
  expect(el).not.toBeNull();
  expect(el!.className).not.toMatch(/\bMui[A-Z]/);
};

describe("Wave 2.5 stateless layout and text primitives", () => {
  describe("Box", () => {
    it("renders pure semantic HTML with .nt-box and zero .Mui* classes without sx or system props", () => {
      const ref = createRef<HTMLDivElement>();
      render(
        <Box
          ref={ref}
          data-testid="box-fast"
          aria-label="Container"
          className="custom-panel my-css-class"
          style={{ opacity: 0.9 }}
        >
          Hello
        </Box>
      );

      const el = screen.getByTestId("box-fast");
      expect(el.tagName).toBe("DIV");
      expect(ref.current).toBe(el);
      expect(el.getAttribute("aria-label")).toBe("Container");
      expect(el.classList.contains("nt-box")).toBe(true);
      expect(el.classList.contains("custom-panel")).toBe(true);
      expect(el.classList.contains("my-css-class")).toBe(true);
      expect((el as HTMLElement).style.opacity).toBe("0.9");
      expectNoMuiClass(el);
    });

    it("supports polymorphic component on the fast path", () => {
      render(
        <Box component="section" data-testid="box-section">
          Section content
        </Box>
      );
      const el = screen.getByTestId("box-section");
      expect(el.tagName).toBe("SECTION");
      expect(el.classList.contains("nt-box")).toBe(true);
      expectNoMuiClass(el);
    });

    it("delegates to MUI Box fallback when sx, system props, or Emotion css-* className is passed", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Box data-testid="box-sx" sx={{ padding: 2 }}>
            With sx
          </Box>
          <Box data-testid="box-sys" p={2} bgcolor="background.paper">
            With system prop
          </Box>
          <Box data-testid="box-emo" className="panel css-1abc2de">
            With emotion class
          </Box>
        </ThemeRoot>
      );

      for (const id of ["box-sx", "box-sys", "box-emo"]) {
        const el = screen.getByTestId(id);
        expect(el.className).toContain("MuiBox-root");
        expect(el.classList.contains("nt-box")).toBe(false);
      }
      // System props must not leak as raw HTML attributes.
      const sysEl = screen.getByTestId("box-sys");
      expect(sysEl.getAttribute("p")).toBeNull();
      expect(sysEl.getAttribute("bgcolor")).toBeNull();
    });
  });

  describe("FlexRow and FlexColumn", () => {
    it("renders FlexRow semantic HTML with canonical spacing, alignment, wrap, and sizing classes", () => {
      const ref = createRef<HTMLDivElement>();
      render(
        <FlexRow
          ref={ref}
          data-testid="flex-row"
          gap={SPACING.md}
          padding={SPACING.lg}
          align="center"
          justify="space-between"
          wrap
          fullWidth
          fullHeight
          className="editor-bar"
          style={{ minHeight: 32 }}
        >
          <span>A</span>
          <span>B</span>
        </FlexRow>
      );

      const el = screen.getByTestId("flex-row");
      expect(el.tagName).toBe("DIV");
      expect(ref.current).toBe(el);
      expect(el.classList.contains("nt-flex-row")).toBe(true);
      expect(el.classList.contains("nt-gap-md")).toBe(true);
      expect(el.classList.contains("nt-pad-lg")).toBe(true);
      expect(el.classList.contains("nt-align-center")).toBe(true);
      expect(el.classList.contains("nt-justify-between")).toBe(true);
      expect(el.classList.contains("nt-flex-wrap")).toBe(true);
      expect(el.classList.contains("nt-full-width")).toBe(true);
      expect(el.classList.contains("nt-full-height")).toBe(true);
      expect(el.classList.contains("editor-bar")).toBe(true);
      expect((el as HTMLElement).style.minHeight).toBe("32px");
      expectNoMuiClass(el);
    });

    it("renders FlexColumn with custom non-canonical gap/padding via CSS vars and polymorphic component", () => {
      render(
        <FlexColumn
          component="section"
          data-testid="flex-col"
          gap={2.5}
          padding="6px 12px"
          align="flex-end"
          justify="space-evenly"
        >
          <span>Item</span>
        </FlexColumn>
      );

      const el = screen.getByTestId("flex-col") as HTMLElement;
      expect(el.tagName).toBe("SECTION");
      expect(el.classList.contains("nt-flex-column")).toBe(true);
      expect(el.classList.contains("nt-gap-custom")).toBe(true);
      expect(el.classList.contains("nt-pad-custom")).toBe(true);
      expect(el.classList.contains("nt-align-end")).toBe(true);
      expect(el.classList.contains("nt-justify-evenly")).toBe(true);
      expect(el.style.getPropertyValue("--nt-flex-gap")).toBe("10px");
      expect(el.style.getPropertyValue("--nt-flex-pad")).toBe("6px 12px");
      expectNoMuiClass(el);
    });

    it("delegates FlexRow and FlexColumn to MUI fallback for sx, callback sx, Emotion css-*, and system props", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <FlexRow data-testid="row-sx" gap={1} sx={{ opacity: 0.8 }}>
            Row
          </FlexRow>
          <FlexColumn
            data-testid="col-fn-sx"
            gap={2}
            sx={(theme) => ({ marginTop: theme.spacing(1) })}
          >
            Col
          </FlexColumn>
          <FlexRow data-testid="row-emo" className="css-9z8y7x">
            Emotion row
          </FlexRow>
          <FlexColumn data-testid="col-sys" mt={1}>
            System prop col
          </FlexColumn>
        </ThemeRoot>
      );

      for (const id of ["row-sx", "col-fn-sx", "row-emo", "col-sys"]) {
        const el = screen.getByTestId(id);
        expect(el.className).toContain("MuiBox-root");
        expect(el.className).not.toContain("nt-flex-");
      }
    });
  });

  describe("Stack", () => {
    it("renders semantic stack without divider and with divider wrappers on the fast path", () => {
      const ref = createRef<HTMLDivElement>();
      render(
        <>
          <Stack ref={ref} data-testid="stack-plain" spacing={SPACING.lg} padding={SPACING.sm} fullWidth>
            <span>1</span>
            <span>2</span>
          </Stack>
          <Stack data-testid="stack-div" spacing={SPACING.md} divider={<Divider />}>
            <span>A</span>
            <span>B</span>
            <span>C</span>
          </Stack>
        </>
      );

      const plain = screen.getByTestId("stack-plain");
      expect(ref.current).toBe(plain);
      expect(plain.classList.contains("nt-stack")).toBe(true);
      expect(plain.classList.contains("nt-gap-lg")).toBe(true);
      expect(plain.classList.contains("nt-pad-sm")).toBe(true);
      expect(plain.classList.contains("nt-full-width")).toBe(true);
      expectNoMuiClass(plain);

      const withDiv = screen.getByTestId("stack-div");
      expect(withDiv.classList.contains("nt-stack")).toBe(true);
      expect(withDiv.classList.contains("nt-gap-md")).toBe(false);
      expectNoMuiClass(withDiv);

      const wrappers = withDiv.querySelectorAll(".nt-stack-divider");
      expect(wrappers).toHaveLength(2);
      expect(wrappers[0].classList.contains("nt-stack-divider--my-xs")).toBe(true);
      expectNoMuiClass(wrappers[0]);
      expect(wrappers[0].querySelector("hr.nt-divider")).not.toBeNull();
    });

    it("delegates Stack to MUI fallback when sx or Emotion className is passed", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Stack data-testid="stack-sx" spacing={1} sx={{ opacity: 0.7 }}>
            <span>One</span>
          </Stack>
          <Stack data-testid="stack-emo" className="css-stack1">
            <span>Two</span>
          </Stack>
        </ThemeRoot>
      );

      expect(screen.getByTestId("stack-sx").className).toContain("MuiBox-root");
      expect(screen.getByTestId("stack-emo").className).toContain("MuiBox-root");
    });
  });

  describe("Text", () => {
    it("renders semantic <p> with size, default weight, family, color, truncate, lineClamp, and component", () => {
      const ref = createRef<HTMLElement>();
      render(
        <>
          <Text ref={ref} data-testid="text-default">
            Default
          </Text>
          <Text data-testid="text-title" size="big" color="primary" component="h2">
            Heading
          </Text>
          <Text data-testid="text-mono" size="small" family="secondary" color="warning" truncate>
            Mono
          </Text>
          <Text data-testid="text-clamp" lineClamp={3} color="#abcdef" align="right">
            Clamped
          </Text>
          <Text data-testid="text-override-weight" size="big" weight={400}>
            Regular big
          </Text>
        </>
      );

      const def = screen.getByTestId("text-default");
      expect(def.tagName).toBe("P");
      expect(ref.current).toBe(def);
      expect(def.classList.contains("nt-text")).toBe(true);
      expectNoMuiClass(def);

      const title = screen.getByTestId("text-title");
      expect(title.tagName).toBe("H2");
      expect(title.classList.contains("nt-text--big")).toBe(true);
      expect(title.classList.contains("nt-text--weight-600")).toBe(true);
      expect(title.classList.contains("nt-text--color-primary")).toBe(true);
      expectNoMuiClass(title);

      const mono = screen.getByTestId("text-mono");
      expect(mono.classList.contains("nt-text--small")).toBe(true);
      expect(mono.classList.contains("nt-text--mono")).toBe(true);
      // Mono family defaults to 400 weight even at size="small".
      expect(mono.classList.contains("nt-text--weight-500")).toBe(false);
      expect(mono.classList.contains("nt-text--color-warning")).toBe(true);
      expect(mono.classList.contains("nt-text--truncate")).toBe(true);

      const clamp = screen.getByTestId("text-clamp") as HTMLElement;
      expect(clamp.classList.contains("nt-text--line-clamp")).toBe(true);
      expect(clamp.style.getPropertyValue("--nt-text-line-clamp")).toBe("3");
      expect(clamp.classList.contains("nt-text--color-custom")).toBe(true);
      expect(clamp.style.getPropertyValue("--nt-text-color")).toBe("#abcdef");
      expect(clamp.classList.contains("nt-text--align-right")).toBe(true);

      const regBig = screen.getByTestId("text-override-weight");
      expect(regBig.classList.contains("nt-text--big")).toBe(true);
      expect(regBig.classList.contains("nt-text--weight-600")).toBe(false);
    });

    it("delegates Text to MUI Typography fallback for sx, dotted palette colors, and Emotion classes", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Text data-testid="text-sx" sx={{ margin: 1 }}>
            With sx
          </Text>
          <Text data-testid="text-palette" color="text.secondary">
            Dotted color
          </Text>
          <Text data-testid="text-emo" className="css-text123">
            Emotion text
          </Text>
        </ThemeRoot>
      );

      for (const id of ["text-sx", "text-palette", "text-emo"]) {
        const el = screen.getByTestId(id);
        expect(el.className).toContain("MuiTypography-root");
        expect(el.classList.contains("nt-text")).toBe(false);
      }
    });
  });

  describe("Label", () => {
    it("renders semantic <label> with required indicator, states, htmlFor, and polymorphic component", () => {
      const ref = createRef<HTMLElement>();
      render(
        <>
          <Label ref={ref} data-testid="label-req" htmlFor="field-a" required>
            Name
          </Label>
          <Label data-testid="label-small-err" size="small" disabled error component="span">
            Error label
          </Label>
        </>
      );

      const req = screen.getByTestId("label-req");
      expect(req.tagName).toBe("LABEL");
      expect(ref.current).toBe(req);
      expect(req.getAttribute("for")).toBe("field-a");
      expect(req.classList.contains("nt-label")).toBe(true);
      expect(req.querySelector(".nt-label__required")?.textContent).toBe("*");
      expectNoMuiClass(req);

      const err = screen.getByTestId("label-small-err");
      expect(err.tagName).toBe("SPAN");
      expect(err.classList.contains("nt-label--small")).toBe(true);
      expect(err.classList.contains("nt-label--disabled")).toBe(true);
      expect(err.classList.contains("nt-label--error")).toBe(true);
      expectNoMuiClass(err);
    });

    it("delegates Label to MUI Typography fallback when sx or Emotion className is passed", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Label data-testid="label-sx" sx={{ mb: 0 }}>
            Custom
          </Label>
          <Label data-testid="label-emo" className="css-lbl1">
            Emo
          </Label>
        </ThemeRoot>
      );

      expect(screen.getByTestId("label-sx").className).toContain("MuiTypography-root");
      expect(screen.getByTestId("label-emo").className).toContain("MuiTypography-root");
    });
  });

  describe("Caption", () => {
    it("renders semantic <p> with size, italic, tone, noWrap, and component on the fast path", () => {
      const ref = createRef<HTMLElement>();
      render(
        <>
          <Caption ref={ref} data-testid="cap-default">
            Helper
          </Caption>
          <Caption
            data-testid="cap-mod"
            size="small"
            color="muted"
            italic
            noWrap
            component="span"
          >
            Muted small
          </Caption>
        </>
      );

      const def = screen.getByTestId("cap-default");
      expect(def.tagName).toBe("P");
      expect(ref.current).toBe(def);
      expect(def.classList.contains("nt-caption")).toBe(true);
      expectNoMuiClass(def);

      const mod = screen.getByTestId("cap-mod");
      expect(mod.tagName).toBe("SPAN");
      expect(mod.classList.contains("nt-caption--small")).toBe(true);
      expect(mod.classList.contains("nt-caption--italic")).toBe(true);
      expect(mod.classList.contains("nt-text--color-muted")).toBe(true);
      expect(mod.classList.contains("nt-text--truncate")).toBe(true);
      expectNoMuiClass(mod);
    });

    it("delegates Caption to MUI Typography fallback when sx, dotted palette color, or Emotion className is passed", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Caption data-testid="cap-sx" sx={{ pl: 1 }}>
            With sx
          </Caption>
          <Caption data-testid="cap-dotted" color="text.secondary">
            Dotted
          </Caption>
          <Caption data-testid="cap-emo" className="css-cap99">
            Emo
          </Caption>
        </ThemeRoot>
      );

      for (const id of ["cap-sx", "cap-dotted", "cap-emo"]) {
        expect(screen.getByTestId(id).className).toContain("MuiTypography-root");
      }
    });
  });

  describe("Divider", () => {
    it("renders semantic <hr> and vertical <div role='separator'> with spacing, variant, color, and muiSkipListHighlight", () => {
      const ref = createRef<HTMLHRElement>();
      render(
        <>
          <Divider ref={ref} data-testid="div-default" />
          <Divider
            data-testid="div-vert"
            orientation="vertical"
            flexItem
            spacing="compact"
            variant="middle"
            color="strong"
          />
          <Divider data-testid="div-inset" variant="inset" spacing="comfortable" color="subtle" />
        </>
      );

      expect(Divider.muiSkipListHighlight).toBe(true);

      const def = screen.getByTestId("div-default");
      expect(def.tagName).toBe("HR");
      expect(ref.current).toBe(def);
      expect(def.classList.contains("nt-divider")).toBe(true);
      expect(def.getAttribute("role")).toBeNull();
      expectNoMuiClass(def);

      const vert = screen.getByTestId("div-vert");
      expect(vert.tagName).toBe("DIV");
      expect(vert.getAttribute("role")).toBe("separator");
      expect(vert.getAttribute("aria-orientation")).toBe("vertical");
      expect(vert.classList.contains("nt-divider--vertical")).toBe(true);
      expect(vert.classList.contains("nt-divider--flex-item")).toBe(true);
      expect(vert.classList.contains("nt-divider--middle-vertical")).toBe(true);
      expect(vert.classList.contains("nt-divider--mx-compact")).toBe(true);
      expect(vert.classList.contains("nt-divider--color-strong")).toBe(true);
      expectNoMuiClass(vert);

      const inset = screen.getByTestId("div-inset");
      expect(inset.classList.contains("nt-divider--inset")).toBe(true);
      expect(inset.classList.contains("nt-divider--my-comfortable")).toBe(true);
      expect(inset.classList.contains("nt-divider--color-subtle")).toBe(true);
      expectNoMuiClass(inset);
    });

    it("delegates Divider to MUI fallback when sx, children, or Emotion className is passed", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Divider data-testid="div-sx" sx={{ opacity: 0.5 }} />
          <Divider data-testid="div-children">OR</Divider>
          <Divider data-testid="div-emo" className="css-div1" />
        </ThemeRoot>
      );

      for (const id of ["div-sx", "div-children", "div-emo"]) {
        const el = screen.getByTestId(id);
        expect(el.className).toContain("MuiDivider-root");
        expect(el.classList.contains("nt-divider")).toBe(false);
      }
    });
  });
});
