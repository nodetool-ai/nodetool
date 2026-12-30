import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import LogsTable, { LogRow } from '../LogsTable';
import { ThemeProvider } from '@mui/material/styles';
import mockTheme from '../../../__mocks__/themeMock';
import { formatTimeOfDay } from '../../../utils/formatUtils';

// Mock UI primitives
jest.mock('../../ui_primitives', () => {
  const CopyButton = (props: React.ComponentProps<"button">) => <button {...props}>Copy</button>;
  CopyButton.displayName = "CopyButton";
  const Text = ({ children, ...props }: React.ComponentProps<"span">) => <span {...props}>{children}</span>;
  Text.displayName = "Text";
  const TextLink = ({ children, asButton, ...props }: React.ComponentProps<"button"> & { asButton?: boolean }) => <button data-as-button={asButton} {...props}>{children}</button>;
  TextLink.displayName = "TextLink";
  const Tooltip = ({ children }: React.PropsWithChildren) => <>{children}</>;
  Tooltip.displayName = "Tooltip";
  const ToolbarIconButton = ({ children, ...props }: React.ComponentProps<"button">) => <button {...props}>{children}</button>;
  ToolbarIconButton.displayName = "ToolbarIconButton";
  const Card = ({ children, ...props }: React.ComponentProps<"div">) => <div {...props}>{children}</div>;
  Card.displayName = "Card";
  const Popover = ({ children, ...props }: React.ComponentProps<"div">) => <div {...props}>{children}</div>;
  Popover.displayName = "Popover";
  const FlexColumn = ({ children, ...props }: React.ComponentProps<"div">) => <div {...props}>{children}</div>;
  FlexColumn.displayName = "FlexColumn";
  const FlexRow = ({ children, ...props }: React.ComponentProps<"div">) => <div {...props}>{children}</div>;
  FlexRow.displayName = "FlexRow";
  // Render every row synchronously: jsdom has no layout, so the real
  // virtualizer would measure zero and show nothing.
  const VirtualList = ({
    items,
    renderItem,
    getItemProps,
    ariaLabel,
    role = "list",
    onScroll
  }: {
    items: unknown[];
    renderItem: (item: never, index: number) => React.ReactNode;
    getItemProps?: (item: never, index: number) => React.HTMLAttributes<HTMLDivElement>;
    ariaLabel?: string;
    role?: string;
    onScroll?: React.UIEventHandler<HTMLDivElement>;
  }) => (
    <div onScroll={onScroll}>
      <div role={role} aria-label={ariaLabel}>
        {items.map((item, index) => (
          <div key={index} {...(getItemProps?.(item as never, index) ?? {})}>
            {renderItem(item as never, index)}
          </div>
        ))}
      </div>
    </div>
  );
  VirtualList.displayName = "VirtualList";
  return {
    __esModule: true,
    ...jest.requireActual('../../ui_primitives/spacing'),
    MOTION: jest.requireActual('../../ui_primitives/tokens').MOTION,
    Z_INDEX: jest.requireActual('../../ui_primitives/tokens').Z_INDEX,
    SHADOW: jest.requireActual('../../ui_primitives/tokens').SHADOW,
    CopyButton,
    Text,
    TextLink,
    Tooltip,
    ToolbarIconButton,
    Card,
    Popover,
    FlexColumn,
    FlexRow,
    VirtualList
  };
});

// Mock MUI Tooltip
jest.mock('@mui/material', () => {
  const actual = jest.requireActual('@mui/material');
  const TooltipMock = ({ children }: React.ComponentProps<"div">) => <div data-testid="tooltip">{children}</div>;
  TooltipMock.displayName = "TooltipMock";
  return {
    ...actual,
    Tooltip: TooltipMock
  };
});

// Mock Icons - define inline to avoid hoisting issues
jest.mock("@nodetool-ai/ui/icons", () => {
  const actual = jest.requireActual("@nodetool-ai/ui/icons");
  const KeyboardArrowDownIcon = () => <span data-testid="arrow-down-icon" />;
  KeyboardArrowDownIcon.displayName = "KeyboardArrowDownIcon";
  const DataObjectIcon = () => <span data-testid="data-object-icon" />;
  DataObjectIcon.displayName = "DataObjectIcon";
  return {
    ...actual,
    KeyboardArrowDownIcon,
    DataObjectIcon
  };
});

// jsdom has no ResizeObserver. Save the prior value (if any) so we don't
// leak a shim into unrelated suites running in the same Jest worker.
class ResizeObserverShim {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const PREVIOUS_RESIZE_OBSERVER = (global as any).ResizeObserver;
beforeAll(() => {
  if ((global as any).ResizeObserver === undefined) {
    (global as any).ResizeObserver = ResizeObserverShim;
  }
});
afterAll(() => {
  (global as any).ResizeObserver = PREVIOUS_RESIZE_OBSERVER;
});

// Bypass virtualization in tests: render every row synchronously.
// jsdom has no layout engine, so @tanstack/react-virtual's measurements
// would return zero and no items would appear.
jest.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 36,
        end: (index + 1) * 36,
        size: 36,
        lane: 0,
      })),
    getTotalSize: () => count * 36,
    measure: () => {},
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

const defaultProps = {
  rows: [],
  rowHeight: 36,
  height: 600,
  showTimestampColumn: true,
};

const renderWithTheme = (component: React.ReactNode) => {
  return render(
    <ThemeProvider theme={mockTheme}>
      {component}
    </ThemeProvider>
  );
};

describe('LogsTable', () => {
  const mockRows: LogRow[] = [
    { severity: 'info', timestamp: 1677657600000, content: 'Log 1' },
    { severity: 'error', timestamp: 1677657601000, content: 'Log 2 Error' },
    { severity: 'warning', timestamp: 1677657602000, content: 'Log 3 Warning' },
  ];

  it('renders empty state correctly', () => {
    renderWithTheme(<LogsTable {...defaultProps} />);
    expect(screen.getByText('No logs to display')).toBeInTheDocument();
  });

  it('renders rows correctly', () => {
    renderWithTheme(<LogsTable {...defaultProps} rows={mockRows} />);
    expect(screen.getByText('Log 1')).toBeInTheDocument();
    expect(screen.getByText('Log 2 Error')).toBeInTheDocument();
    expect(screen.getByText('Log 3 Warning')).toBeInTheDocument();
  });

  it('filters rows by severity', () => {
    renderWithTheme(<LogsTable {...defaultProps} rows={mockRows} severities={['error']} />);
    expect(screen.queryByText('Log 1')).not.toBeInTheDocument();
    expect(screen.getByText('Log 2 Error')).toBeInTheDocument();
    expect(screen.queryByText('Log 3 Warning')).not.toBeInTheDocument();
  });

  it('toggles expansion on row click', () => {
    renderWithTheme(<LogsTable {...defaultProps} rows={mockRows} />);
    const row1Content = screen.getByText('Log 1');
    const row1Container = row1Content.closest('.row');

    expect(row1Container).not.toHaveClass('expanded');

    // Click to expand
    fireEvent.click(row1Content);

    const row1ContentAfter = screen.getByText('Log 1');
    const row1ContainerAfter = row1ContentAfter.closest('.row');
    expect(row1ContainerAfter).toHaveClass('expanded');
  });

  it('shows workflow, run, node, and timestamp context and reveals the node', () => {
    const onRevealNode = jest.fn();
    renderWithTheme(
      <LogsTable
        {...defaultProps}
        rows={[{
          severity: 'error',
          workflowId: 'workflow-1',
          workflowName: 'Image workflow',
          jobId: '1234567890abcdef',
          nodeId: 'node-1',
          nodeName: 'Generate image',
          timestamp: 1677657601000,
          content: 'Provider failed'
        }]}
        onRevealNode={onRevealNode}
      />
    );

    expect(screen.getByText('Image workflow')).toBeInTheDocument();
    expect(screen.getByText('Run #12345678')).toHaveAttribute('title', '1234567890abcdef');
    expect(screen.getByText(formatTimeOfDay(1677657601000))).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal node Generate image' }));
    expect(onRevealNode).toHaveBeenCalledWith('workflow-1', 'node-1');
  });
});
