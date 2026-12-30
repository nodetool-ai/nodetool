import type { Shadows } from "@mui/material/styles";

const BLACK_RGBA = /rgba\(0,\s*0,\s*0,\s*([\d.]+)\)/g;

/**
 * MUI's elevation shadows (`theme.shadows`, used by Paper `elevation`, Dialog,
 * Popover and Menu) are fixed black at full strength in both schemes. Rewrite
 * each shade to scale by the palette's `c_shadow_alpha`, the multiplier the
 * `SHADOW` tokens use, so the light scheme gets the same softer shadows while
 * the dark scheme (`c_shadow_alpha: 1`) is unchanged.
 */
export const scaleShadowsByScheme = (shadows: Shadows): Shadows =>
  shadows.map((shadow) =>
    shadow.replace(
      BLACK_RGBA,
      (_match, alpha: string) =>
        `rgba(var(--palette-common-blackChannel) / calc(${alpha} * var(--palette-c_shadow_alpha, 1)))`
    )
  ) as Shadows;
