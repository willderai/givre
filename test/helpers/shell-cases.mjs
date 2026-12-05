// Commands the guard must refuse because a shell would expand or re-split a word, so the argv a
// shell passes is not the command the guard read. Each starts with a command both roles may
// run (browse goto/click, findings show). Shared by the guard tests.

/** Commands with shell expansion in a word: zsh glob qualifiers, EQUALS and magicequalsubst, globs, braces, tildes, quotes, # and more. */
export const EXPANSIONS = [
  "node bin/findings.mjs show *(e:'touch pwned':)",   // zsh glob qualifier: runs code
  "node bin/findings.mjs show *(e:touch:)",
  "node bin/findings.mjs show *(+cmd)",               // zsh glob qualifier: runs a function
  "node bin/findings.mjs show =node",                 // zsh EQUALS: the path of a program
  "node bin/findings.mjs show a==node",               // zsh magicequalsubst: a=<the path of node>
  "node bin/browse.mjs goto ,==node",
  "node bin/browse.mjs goto a=x:=node",               // magicequalsubst after a colon
  "node bin/browse.mjs goto =(id)",                   // zsh process substitution
  "node bin/browse.mjs goto ~",
  "node bin/browse.mjs goto ~/x",
  "node bin/browse.mjs goto /x=~",
  "node bin/browse.mjs goto /*",
  "node bin/browse.mjs goto /?",
  "node bin/browse.mjs goto /[ab]",
  "node bin/browse.mjs goto /a^b",                    // zsh extendedglob
  "node bin/browse.mjs goto {a,b}",
  "node bin/browse.mjs goto @(x)",                    // bash extglob
  "node bin/browse.mjs goto (x)",
  "node bin/browse.mjs goto 'x'",
  "node bin/browse.mjs goto it's",
  "node bin/browse.mjs goto #",
  "node bin/browse.mjs goto /x#y",
  "node bin/findings.mjs show !!",
  'node bin/browse.mjs click "Sign up!"',
  'node bin/browse.mjs goto x"y"',
  'node bin/browse.mjs click "a""b"',
  'node bin/browse.mjs click "a"b',
  'node bin/browse.mjs click "unclosed',
  'node bin/browse.mjs click "bell\u0007"',
  "node bin/browse.mjs goto  /",
  "node bin/browse.mjs goto /\tx",
  "node bin/browse.mjs goto /café",
  "node bin/findings.mjs show ",
];
