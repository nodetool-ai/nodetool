import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { DocumentListPanel } from "../DocumentListPanel";

describe("DocumentListPanel", () => {
  it("renders the supplied error action in the error state", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <DocumentListPanel
          singular="skill"
          plural="skills"
          documents={undefined}
          isLoading={false}
          isError
          errorMessage="Request failed"
          errorAction={<button type="button">Report this error</button>}
          emptyDescription="Create a skill."
          deleteTarget={null}
          onCancelDelete={jest.fn()}
          onConfirmDelete={jest.fn()}
          renderItem={() => null}
        />
      </ThemeProvider>
    );

    expect(
      screen.getByRole("button", { name: "Report this error" })
    ).toBeInTheDocument();
  });

  it("lists undated documents last under their own heading, not a broken date", () => {
    // Shipped skills carry no row, so their updatedAt is "". Study 26: the
    // Skills panel headed them "NAN SEC AGO".
    render(
      <ThemeProvider theme={mockTheme}>
        <DocumentListPanel
          singular="skill"
          plural="skills"
          documents={[
            { id: "system:b", name: "built-in b", updatedAt: "" },
            { id: "mine", name: "my skill", updatedAt: new Date().toISOString() },
            { id: "system:a", name: "built-in a", updatedAt: "" }
          ]}
          isLoading={false}
          isError={false}
          emptyDescription="Create a skill."
          deleteTarget={null}
          onCancelDelete={jest.fn()}
          onConfirmDelete={jest.fn()}
          renderItem={(doc) => <div data-testid="row">{doc.name}</div>}
          undatedGroupLabel="Built in"
        />
      </ThemeProvider>
    );

    expect(screen.queryByText(/nan/i)).not.toBeInTheDocument();
    expect(screen.getByText("Built in")).toBeInTheDocument();
    expect(screen.getAllByTestId("row").map((row) => row.textContent)).toEqual([
      "my skill",
      "built-in b",
      "built-in a"
    ]);
  });
});
