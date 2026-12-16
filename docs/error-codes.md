# KiStates error codes

Every failed run ends with its code in brackets, for example
`Send now: the Workshop did not confirm a message (TIMEOUT). The next hourly update tries again. [NEEDS_SEND_UNCONFIRMED]`.
The code appears in the Workshop's run history and in the panel notice.
A companion's last error also appears in **Needs diagnostics → Last error**
with its code, what it means, where it happened (stage), the message key and the time.

## Run codes (end of run summary)

| Code | Where | Meaning | What to check |
|---|---|---|---|
| `APP_INVALID_EVENT` | any run | The Workshop event is missing or invalid. | Workshop runtime; re-copy `run/clockEntry.js`. |
| `APP_UNKNOWN_ACTION` | action | The panel called an action that `kin.json` does not list. | `kin.json` and `screen/` are from the same commit. |
| `APP_UNEXPECTED_ERROR` | any run | An unexpected error stopped the run. | Copy the run log; report it. |
| `CLOCK_TIME_ZONE` | Clock | The run time zone is missing or invalid and no saved one exists. | Start the Clock once in a run that has a time zone. |
| `CLOCK_INVALID_STATE` | Clock | `clock-state.json` is damaged. | Use "Reset and start" (a copy is kept in `clock-state.corrupt.json`). |
| `CLOCK_INVALID_EVENT` | Clock | The Clock command or event is not one the Clock knows. | Same commit for panel and run files. |
| `CLOCK_INVALID_CONTROL` | Clock | The command does not apply to the current state (e.g. Pause when stopped). | Refresh the panel. |
| `CLOCK_INVALID_TIME` | Clock | The run time is invalid or earlier than the last run. | Device/Workshop clock. |
| `CLOCK_READ_FAILED` | Clock | The Workshop did not return `clock-state.json`. | Workshop storage; try again. |
| `CLOCK_WRITE_FAILED` | Clock | The Workshop did not confirm saving `clock-state.json`. | Workshop storage; try again. |
| `CLOCK_RUN_FAILED` | Clock | Unexpected error inside the Clock. | Copy the run log; report it. |
| `NEEDS_INVALID_INPUT` | Needs action or tick | The action or tick input is invalid (no companion selected, bad time). | Select a companion; same commit for all files. |
| `NEEDS_KIN_NOT_ATTACHED` | Needs action | The selected companion is not attached to the app. | Attach the Kin in the Workshop. |
| `NEEDS_ROSTER_UNAVAILABLE` | Needs action or tick | The Workshop did not return the list of attached companions. | Workshop `kins` call; try again. |
| `NEEDS_STATE_READ_FAILED` | Needs | The Workshop did not return `needs-state.json`. | Workshop storage; try again. |
| `NEEDS_STATE_DAMAGED` | Needs | `needs-state.json` cannot be read. | Interview offers "Reset and restart interview" (copy kept in `needs-state.corrupt.json`). |
| `NEEDS_STATE_WRITE_FAILED` | Needs | The Workshop did not confirm saving `needs-state.json`. | Workshop storage; try again. |
| `NEEDS_STATE_BACKUP_FAILED` | Interview | The copy of the damaged data could not be saved, so nothing was reset. | Workshop storage; try again. |
| `NEEDS_STATE_CONFLICT` | Needs | Another run changed the companion at the same time. | Try again; the other run's data was kept. |
| `NEEDS_RECORD_INVALID` | Needs | The stored companion record is invalid. | Restart the Interview for that companion. |
| `NEEDS_NOT_READY` | Substance / Send now | The companion has no Needs yet (Interview incomplete or no hourly update yet). | Finish the Interview; wait for the first hourly update. |
| `NEEDS_INTERVIEW_NO_ANSWER` | Interview | The companion did not answer the Interview questions. | See the companion code in Needs diagnostics (e.g. `TIMEOUT`, `RATE_LIMITED`). |
| `NEEDS_INTERVIEW_WINDOW_ENDED` | Interview | The 5-minute window ended before every trait was confirmed. Progress was saved. | Start the Interview again. |
| `NEEDS_SUBSTANCE_NOT_CHANGED` | Substance module | The substance questions were not answered or not readable. | See the companion code in Needs diagnostics. |
| `NEEDS_SEND_OUT_OF_TIME` | Send now | The run ran out of time; the rest goes out at the next hourly update. | Nothing; or press Send now again. |
| `NEEDS_SEND_UNCONFIRMED` | Send now | The Workshop did not confirm a message. The companion code is shown in the summary. | See the companion code. |
| `NEEDS_TICK_PARTIAL` | Hourly update | Part of the hourly update was not confirmed. The codes in parentheses say which parts. | See each listed code. |
| `NEEDS_UNEXPECTED_ERROR` | Needs | An unexpected error stopped the Needs run. | Copy the run log; report it. |

## Companion codes (Needs diagnostics → Last error)

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | The app sent an invalid request to the Workshop. |
| `INVALID_RESPONSE` | The Workshop returned an answer the app could not read. |
| `EMPTY_RESPONSE` | The companion returned an empty answer. |
| `LIMIT_EXCEEDED` | The question, message or answer was over the size limit. |
| `KIN_NOT_FOUND` | The Workshop did not find the companion. |
| `PERMISSION_DENIED` | The Workshop refused the call (permission, 401/403). |
| `TIMEOUT` | The companion did not answer in time. |
| `RATE_LIMITED` | Too many calls: Kindroid asked to wait (429). |
| `PLATFORM_UNAVAILABLE` | Kindroid was unavailable (503). |
| `COMMUNICATION_FAILED` | The call to the Workshop failed. |
| `UNKNOWN_OUTCOME` | The Workshop did not confirm whether the call worked. |
| `RUN_BUDGET_EXHAUSTED` | The run ran out of time. The next run continues. |
| `KIN_ROSTER_UNAVAILABLE` | The list of attached companions was unavailable. |
| `INVALID_INTERVIEW_RESPONSE` | The interview answer had no valid option. |
| `INVALID_SUBSTANCE_RESPONSE` | The substance answer had no valid option. |
| `UNCONFIRMED_POLAR_ASSESSMENT` | The yes/no answer had no valid yes or no. |
| `INVALID_CLOSED_ASSESSMENT` | Some details of the answer were invalid and ignored. |

## Stages

| Stage | Shown as | What ran |
|---|---|---|
| `interview` | Interview | An Interview Ask. |
| `substance` | Substance questions | The substance module Ask. |
| `polar` | Hourly check (yes/no) | The hourly yes/no Ask. |
| `closed` | Hourly check (details) | The hourly details Ask. |
| `tell` | Sending a message | A Tell (the key names the Need, e.g. `needs.energy.event`). |
| `retract` | Removing a message | Removing a Tell that no longer applies. |
