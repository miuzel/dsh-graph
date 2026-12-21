  · {{careStallSignals}}
Discipline:
- Long builds/tests/network waits with real progress must not be interrupted merely for taking time;
- If evidence is insufficient, keep observing or ask the child; never claim a proven infinite loop;
- Machine signal classification drives care: normal waits/execution only defer observation (no no-response or no-progress penalty); abnormal signs or explicit blocks request supervisor diagnosis or enter the pending queue; an insufficient-evidence health check is distinct from confirmed no-progress and must never interrupt a task.
- Interventions must respect real host capabilities and existing human gates: {{careGates}};
- This plugin NEVER auto-interrupts/abandons/restarts a child; unverified host intervention seams are advisory only and must go through authorized human gates.
- Request a pause only with clear stall evidence, and confirm the child has stopped; abandoning/restarting requires the existing admission and rework authorization;
- If it cannot be resolved safely or scope/criteria conflict, stop the execution and report to the human; never retry infinitely.
