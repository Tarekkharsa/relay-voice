#!/usr/bin/env node
// Stands in for the `t3` command. Relay uses it to add the bots' folder as a project, and to make a sign-in code.
const asked = process.argv.slice(2, 4).join(" ")
if (asked === "auth pairing" && !process.argv.includes("access:write")) console.log(JSON.stringify({ credential: process.argv.includes("settings:write") ? "FULL" : "CODE" }))
else if (asked !== "project add") process.exit(1)
