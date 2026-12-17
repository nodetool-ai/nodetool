# Smell baseline

Fowler's code smells (_Refactoring_, chapter 3) for design questions that the
repository documents no rule for. A documented rule always wins. A smell is a
labelled heuristic, such as "possible Feature Envy". Report one only with a
concrete consequence in this diff, at severity `nit` unless it causes a
defect.

| Smell | What it is | Correction |
|---|---|---|
| Mysterious Name | A name that does not tell what the thing does or holds | Rename it. If no clear name exists, the design is unclear |
| Duplicated Code | The same logic in more than one hunk or file of the change | Extract the shared logic and call it from both sites |
| Feature Envy | A method that uses another object's data more than its own | Move the method to the data it uses |
| Data Clumps | The same few fields or parameters always travel together | Bundle them into one type |
| Primitive Obsession | A string or number stands in for a domain concept | Give the concept a small type |
| Repeated Switches | The same `switch` or `if` cascade on one type recurs | Use polymorphism, or one map that both sites share |
| Shotgun Surgery | One logical change needs edits across many files | Gather what changes together into one module |
| Divergent Change | One module is edited for unrelated reasons | Split it so each module has one reason to change |
| Speculative Generality | Abstraction, parameters or hooks for needs the spec does not have | Delete it and inline until a real need exists |
| Message Chains | `a.b().c().d()` navigation the caller depends on | Hide the walk behind one method on the first object |
| Middle Man | A class or function that only delegates | Remove it and call the target |
| Refused Bequest | A subclass that ignores or overrides most of what it inherits | Use composition |
