/**
 * Open/close state for the tab bar's "+ New" menu, so Home's getting-started
 * checklist can open the same menu the "Open or create a tab" button opens.
 */
import { create } from "zustand";

interface NewTabMenuState {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useNewTabMenuStore = create<NewTabMenuState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((state) => ({ open: !state.open }))
}));
