import { check } from "./service.ts";

check(process.argv[2] === "--until-target" ? "target" : process.argv[2] === "--auto" ? "daily" : "monitor");
