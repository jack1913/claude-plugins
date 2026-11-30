// fixture: a task page's data file as the master keeps it (hand-formatted blocks around the asks and tasks)
window.DASH = {
  workSet: "Work set fixture",
  days: ["2026-11-30"],
  updated: "2026-11-30 10:00",
  waitingNow: "Nothing waits for you right now.",
  standing: [
    "Pushes and merges only at the end of the day, on the user's word.",
    "Linked questions are one task, one at a time."
  ],
  asks: [
    {"id":"A7","task":"T2","state":"answered","asked":"11-30 09:00","question":"Which database should the importer use for the staging copy of the customer table?","facts":[],"recommend":"","answer":"“Postgres, the staging one”","answered":"11-30 09:10"},
    {"id":"A9","task":"T2","state":"open","asked":"11-30 09:30","question":"Should the importer retry a failed row?","facts":[],"recommend":""}
  ],
  epicsAsOf: {},
  epics: [
    { epic: "EPIC-1 x", repos: [{ repo: "backend", tasks: "7 of 7 landed" }] }
  ],
  sessions: [
    { name: "w1", state: "clean", model: "sonnet medium", job: "-", context: "0 (fresh)" }
  ],
  tasks: [
    {"id":"T2","day":"11-30 08:00","origin":"added","title":"Build the importer for the customer staging table","status":"running","who":"w1","evidence":"-","reports":[{"label":"plan","path":"C:/work/plan.html"}],"sub":["A9 ASKED 11-30: Should the importer retry a failed row?"]},
    {"id":"T5","day":"11-30 08:30","origin":"added","title":"Write the release notes","status":"done","who":"w2","evidence":"-","reports":[],"sub":[]}
  ]
};
