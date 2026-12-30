import { createContext, useContext } from "react";

export const TimelineSimpleModeContext = createContext(false);

export const useTimelineSimpleMode = (): boolean =>
  useContext(TimelineSimpleModeContext);
