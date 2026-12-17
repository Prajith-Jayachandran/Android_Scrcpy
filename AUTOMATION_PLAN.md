# Aether Automation Studio

The first milestone is a repeatable application smoke test on an explicitly selected USB device. The recorder remains available. Automation must stop on lock, loss of authorization or a device change. A scheduled job may never unlock a workspace.

| Order | Feature | Deliverable and acceptance test |
| --- | --- | --- |
| 1 | Macro library and templates | Started. My macros saves named, timestamped versions per phone inside the encrypted vault. Next add folders, reusable subflows and templates that require a device binding before use. Verify loading an older version preserves newer versions. |
| 2 | UI element recognition | Add a selector step using resource ID, visible text or accessibility description from Android UI Automator. Require a unique match in the expected package. Test with reordered buttons and duplicate labels. Keep hierarchy data in memory. |
| 3 | Intelligent screen recognition | Extend current English OCR and baseline checks with selected regions, icon matching and stable-frame waits. Test loading animations, timeouts and low-confidence matches. No external screenshots. |
| 4 | Automatic error recovery | Extend pause and retry with named checkpoints, capped waits and safe return paths. Never retry a side effect without confirmation. Test a slow launch, a changed account and disconnection during a wait. |
| 5 | Visual workflow builder | Build an editor for draggable steps, branches, loops and named variables. Show a preview and validate the workflow before execution. Test round-trip JSON and invalid branches. |
| 6 | Application testing suite | Add assertions, elapsed time, optional redacted evidence and local reports. Start with launch, wait for element and verify text. Test a passing build and an intentionally unmet assertion. |
| 7 | Data-driven automation | Map CSV and spreadsheet columns to typed inputs. Validate rows, preview sample data and report per-row outcomes. Test empty values, Unicode and malformed rows. |
| 8 | Multi-device manager | Extend synchronized playback to independent device queues with different workflows, individual cancellation and results. Verify failure on one phone cannot dispatch to another. |
| 9 | Scheduling | Add time, interval and device-connected triggers with missed-run policy. Require an unlocked owner and approved device. Test time zones, duplicate events and lock during a job. |
| 10 | Natural-language creation | Generate draft workflows from instructions using a local model or an explicitly approved service. Limit output to validated actions. Require preview and approval before execution. Test unsupported requests and ensure no screen or clipboard data leaves by default. |

Each milestone adds positive, cancellation and failure tests to test_suite.py. Live device actions require an explicitly selected test phone. Cross-device templates must never carry stored credentials or private screenshots by default.
