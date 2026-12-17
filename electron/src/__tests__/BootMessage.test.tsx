import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BootMessage from "../components/BootMessage";

test("a startup error replaces installation progress and keeps recovery actions visible", () => {
  const reason = "Database setup failed because the directory does not exist";
  const html = renderToStaticMarkup(
    <BootMessage
      status="error"
      message="Starting server"
      errorMessage={reason}
      showUpdateSteps
      progressData={{ componentName: "Python", progress: 10, action: "Installing" }}
      onRetry={jest.fn()}
      onOpenLogs={jest.fn()}
    />
  );
  expect(html).toContain('role="alert"');
  expect(html.split(reason)).toHaveLength(2);
  expect(html).toContain("Retry start");
  expect(html).toContain("Open logs");
  expect(html).not.toContain("Starting server");
  expect(html).not.toContain("update-steps");
});
