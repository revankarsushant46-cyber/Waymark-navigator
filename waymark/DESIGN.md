# Waymark workspace design

**Mode:** Operate. The developer reads a local route graph late in a work session,
with another terminal open. Hierarchy favors paths and decision state, not decorative hero copy.

- Ground: ivory #f4f5f2; slate body #17272b; cool neutral tool rail #e8eeec.
- Accent: teal #14685e for verified selected path and actions. Amber #8a5100 for partial
  or stopped discovery. Full borders, no gradient controls or glowy terminal styling.
- Native system sans for readable dense UI; monospace only for paths/identifiers.
- Workspace: file/source control in top bar, selectable path list in side rail, true
  graph map with directed connectors, exact route steps and export in inspector.
- Responsive stacking on smaller screens, scrollable real graph viewport; no hidden
  default dropdowns; explicit start/destination selection.
- The example is identified as illustrative. Real imports show their actual capture
  status; a partial graph does not imply unreachable links beyond its scope.
- Import, empty/invalid, selected node, no route, and successful route states use
  concise messages. Motion is limited to selection feedback; reduced-motion honored.
