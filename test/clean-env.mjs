// Loaded before every unit test run (`node --import`, scripts/checks.mjs), and by test/temp.ts for a file run by itself: a
// test run started in a Gooko conversation is the one a plain terminal has. An agent's shell carries its conversation's
// variables (GOOKO_HOME, the person's skill folders, PI_CODING_AGENT_DIR …), and the code under test takes them for its own.
//
// All of them go but those a person or CI sets for the tests themselves, so one a conversation is given later goes too.
const FOR_THE_TESTS = /^GOOKO_(HAS_TURN|CHECKS_VERBOSE|UPDATE_FIXTURES|PROMPT_WIRE|TEST_.+)$/;

for (const name of Object.keys(process.env)) if (/^(GOOKO|PI)_/.test(name) && !FOR_THE_TESTS.test(name)) delete process.env[name];
