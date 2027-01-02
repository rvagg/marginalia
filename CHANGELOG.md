## [0.28.0](https://github.com/rvagg/marginalia/compare/v0.27.1...v0.28.0) (2027-01-02)

### Features

* add another worktree to the review from the page ([#148](https://github.com/rvagg/marginalia/issues/148)) ([2db6662](https://github.com/rvagg/marginalia/commit/2db666281a3c417c94fb617d53ad82fa89bac452))

## [0.27.1](https://github.com/rvagg/marginalia/compare/v0.27.0...v0.27.1) (2027-01-02)

### Bug Fixes

* allow 2 seconds to look up the reviewer's name, and log a failure ([#147](https://github.com/rvagg/marginalia/issues/147)) ([bd2935f](https://github.com/rvagg/marginalia/commit/bd2935ff7ae8ecefdebc401d8e3889eea661fb2a))

### Trivial Changes

* **deps-dev:** bump @semantic-release/changelog from 7.0.0 to 8.0.0 ([#146](https://github.com/rvagg/marginalia/issues/146)) ([925bc8a](https://github.com/rvagg/marginalia/commit/925bc8ab2d7836a5139eaae7193e1eb93bb1dcc0))
* **deps-dev:** bump @semantic-release/git from 11.0.1 to 12.0.0 ([#145](https://github.com/rvagg/marginalia/issues/145)) ([d03cde9](https://github.com/rvagg/marginalia/commit/d03cde98cd619623ab73df237d56e92db30926ca))

## [0.27.0](https://github.com/rvagg/marginalia/compare/v0.26.2...v0.27.0) (2027-01-02)

### Features

* show several worktrees in one review, each in a tab ([#143](https://github.com/rvagg/marginalia/issues/143)) ([dc4995a](https://github.com/rvagg/marginalia/commit/dc4995ae000fb615dd2cbf4df7f4ccbf7e05ebb9)), closes [#81](https://github.com/rvagg/marginalia/issues/81)

## [0.26.2](https://github.com/rvagg/marginalia/compare/v0.26.1...v0.26.2) (2027-01-02)

### Trivial Changes

* **deps:** bump the npm-minor-patch group with 8 updates ([#144](https://github.com/rvagg/marginalia/issues/144)) ([87db913](https://github.com/rvagg/marginalia/commit/87db9137fd897a22235a46b383acf43221ea8a64))

## [0.26.1](https://github.com/rvagg/marginalia/compare/v0.26.0...v0.26.1) (2027-01-01)

### Bug Fixes

* run starts and stops one at a time ([#141](https://github.com/rvagg/marginalia/issues/141)) ([e403cb0](https://github.com/rvagg/marginalia/commit/e403cb041607db317590d3d9a6f962fdf2942367))

### Code Refactoring

* keep a review's diff in an object of its own ([#140](https://github.com/rvagg/marginalia/issues/140)) ([da7c34c](https://github.com/rvagg/marginalia/commit/da7c34cd13877cfbb321564c1ddaaaae39c5b0d9))
* split up the page's code ([#142](https://github.com/rvagg/marginalia/issues/142)) ([5ffbdc1](https://github.com/rvagg/marginalia/commit/5ffbdc11601c42c1aa95612d07b2d19e53751a1b))

## [0.26.0](https://github.com/rvagg/marginalia/compare/v0.25.1...v0.26.0) (2027-01-01)

### Features

* wake Codex when you comment ([#138](https://github.com/rvagg/marginalia/issues/138)) ([f5cc038](https://github.com/rvagg/marginalia/commit/f5cc038e1d224104b5ae793de90b7e8ed007f6fd))

## [0.25.1](https://github.com/rvagg/marginalia/compare/v0.25.0...v0.25.1) (2027-01-01)

### Bug Fixes

* keep a cut emoji from losing a comment ([#136](https://github.com/rvagg/marginalia/issues/136)) ([a3e5f20](https://github.com/rvagg/marginalia/commit/a3e5f20c9363741a62f1614bb61f813820ef4ec3))

## [0.25.0](https://github.com/rvagg/marginalia/compare/v0.24.0...v0.25.0) (2027-01-01)

### Features

* tell the agent which threads a commit left unresolved ([#135](https://github.com/rvagg/marginalia/issues/135)) ([790230b](https://github.com/rvagg/marginalia/commit/790230b688b53204f1ef9ae834859f59d4243c42)), closes [#128](https://github.com/rvagg/marginalia/issues/128)

## [0.24.0](https://github.com/rvagg/marginalia/compare/v0.23.2...v0.24.0) (2026-12-31)

### Features

* put threads away once their code is committed ([#133](https://github.com/rvagg/marginalia/issues/133)) ([f830dd9](https://github.com/rvagg/marginalia/commit/f830dd909dab05c2be6c75f338dba21939ec0034))

### Code Refactoring

* move a review's state into an object of its own ([#131](https://github.com/rvagg/marginalia/issues/131)) ([0a4e6ec](https://github.com/rvagg/marginalia/commit/0a4e6eca6b9cc1d6e30c6d35771271a2e042fe6b))
* read what describes a session in one place ([#132](https://github.com/rvagg/marginalia/issues/132)) ([b56c0a9](https://github.com/rvagg/marginalia/commit/b56c0a97fc41ee35f16bfc9e60845de8ae4c13a0))

## [0.23.2](https://github.com/rvagg/marginalia/compare/v0.23.1...v0.23.2) (2026-12-30)

### Tests

* run marginalia end to end as an agent and a page do ([#130](https://github.com/rvagg/marginalia/issues/130)) ([cdbae09](https://github.com/rvagg/marginalia/commit/cdbae0955c75df7ab986464df4d26645bdebdf26))

## [0.23.1](https://github.com/rvagg/marginalia/compare/v0.23.0...v0.23.1) (2026-12-30)

### Bug Fixes

* stop hung git and silent pages from stalling marginalia ([#129](https://github.com/rvagg/marginalia/issues/129)) ([935444d](https://github.com/rvagg/marginalia/commit/935444d18bf435ef041e82d13a50931cb1731c0b))

## [0.23.0](https://github.com/rvagg/marginalia/compare/v0.22.0...v0.23.0) (2026-12-29)

### Features

* show when the agent hasn't picked up a comment ([#127](https://github.com/rvagg/marginalia/issues/127)) ([9c79e24](https://github.com/rvagg/marginalia/commit/9c79e24b694bfbca0c8c8c18475cca7a6972c57a)), closes [#104](https://github.com/rvagg/marginalia/issues/104)

## [0.22.0](https://github.com/rvagg/marginalia/compare/v0.21.0...v0.22.0) (2026-12-29)

### Features

* show the reviewer's GitHub username on comments ([#126](https://github.com/rvagg/marginalia/issues/126)) ([16375a3](https://github.com/rvagg/marginalia/commit/16375a333f337afc9ab8672a535bc024639d23da)), closes [#121](https://github.com/rvagg/marginalia/issues/121)

## [0.21.0](https://github.com/rvagg/marginalia/compare/v0.20.0...v0.21.0) (2026-12-28)

### Features

* let the agent start threads ([#125](https://github.com/rvagg/marginalia/issues/125)) ([e060498](https://github.com/rvagg/marginalia/commit/e0604988b24eea93735c273ac9958ddec83f14cf)), closes [#116](https://github.com/rvagg/marginalia/issues/116)

## [0.20.0](https://github.com/rvagg/marginalia/compare/v0.19.0...v0.20.0) (2026-12-28)

### Features

* comment on ranges and deleted lines in tabs ([#124](https://github.com/rvagg/marginalia/issues/124)) ([6c3652d](https://github.com/rvagg/marginalia/commit/6c3652d984d41e9f40f7f7d367b3769c9ba4bf6f)), closes [#115](https://github.com/rvagg/marginalia/issues/115)

## [0.19.0](https://github.com/rvagg/marginalia/compare/v0.18.0...v0.19.0) (2026-12-28)

### Features

* comment under the line in tabs ([#123](https://github.com/rvagg/marginalia/issues/123)) ([3d53c25](https://github.com/rvagg/marginalia/commit/3d53c25ba995cfaf9f36a683e654317d058b043b)), closes [#114](https://github.com/rvagg/marginalia/issues/114)

## [0.18.0](https://github.com/rvagg/marginalia/compare/v0.17.3...v0.18.0) (2026-12-28)

### Features

* keep code in tabs up to date with edits ([#122](https://github.com/rvagg/marginalia/issues/122)) ([dbb3510](https://github.com/rvagg/marginalia/commit/dbb3510a7ce3ff9370c6086edab98bed59b7272c)), closes [#113](https://github.com/rvagg/marginalia/issues/113)

## [0.17.3](https://github.com/rvagg/marginalia/compare/v0.17.2...v0.17.3) (2026-12-28)

### Bug Fixes

* let :/text find a base by commit message ([#120](https://github.com/rvagg/marginalia/issues/120)) ([b441f2d](https://github.com/rvagg/marginalia/commit/b441f2dbaaacca9dc289020ebb85a5f0863b9f8e))

## [0.17.2](https://github.com/rvagg/marginalia/compare/v0.17.1...v0.17.2) (2026-12-28)

### Bug Fixes

* don't lose a comment when the waiting curl dies ([#119](https://github.com/rvagg/marginalia/issues/119)) ([acf1e53](https://github.com/rvagg/marginalia/commit/acf1e534ea47e83c13021c6cbddac5451d629ab7)), closes [#110](https://github.com/rvagg/marginalia/issues/110) [#111](https://github.com/rvagg/marginalia/issues/111)

## [0.17.1](https://github.com/rvagg/marginalia/compare/v0.17.0...v0.17.1) (2026-12-28)

### Bug Fixes

* let a short hex name match its own branch or tag ([#118](https://github.com/rvagg/marginalia/issues/118)) ([f8abea8](https://github.com/rvagg/marginalia/commit/f8abea8395eb306e80588ae70d7e0f18329c9c5a)), closes [#117](https://github.com/rvagg/marginalia/issues/117)

## [0.17.0](https://github.com/rvagg/marginalia/compare/v0.16.0...v0.17.0) (2026-12-28)

### Features

* let the agent show drawings beside the diff ([#112](https://github.com/rvagg/marginalia/issues/112)) ([58ca524](https://github.com/rvagg/marginalia/commit/58ca524a9973cf8066653ceb2d577783d330abe8))

## [0.16.0](https://github.com/rvagg/marginalia/compare/v0.15.0...v0.16.0) (2026-12-26)

### Features

* navigate the file tree from the keyboard ([#109](https://github.com/rvagg/marginalia/issues/109)) ([0af2366](https://github.com/rvagg/marginalia/commit/0af23662663b4cf5ad56c10058a017b8717c1ab9)), closes [#74](https://github.com/rvagg/marginalia/issues/74)

## [0.15.0](https://github.com/rvagg/marginalia/compare/v0.14.1...v0.15.0) (2026-12-26)

### Features

* resize the file tree and Comments panel ([#108](https://github.com/rvagg/marginalia/issues/108)) ([8d7645e](https://github.com/rvagg/marginalia/commit/8d7645e6710e9dce658d6f3c299471ab88661bb3)), closes [#79](https://github.com/rvagg/marginalia/issues/79)

## [0.14.1](https://github.com/rvagg/marginalia/compare/v0.14.0...v0.14.1) (2026-12-26)

### Bug Fixes

* use real paths for renamed files ([#107](https://github.com/rvagg/marginalia/issues/107)) ([e9d6057](https://github.com/rvagg/marginalia/commit/e9d60572ca60140473fcb29963a4df0de2e64166)), closes [#63](https://github.com/rvagg/marginalia/issues/63)

## [0.14.0](https://github.com/rvagg/marginalia/compare/v0.13.0...v0.14.0) (2026-12-26)

### Features

* wake Claude for comments without channels ([#106](https://github.com/rvagg/marginalia/issues/106)) ([9784617](https://github.com/rvagg/marginalia/commit/97846177cb1fd19941d85302efdb898c445815d7)), closes [#103](https://github.com/rvagg/marginalia/issues/103)

## [0.13.0](https://github.com/rvagg/marginalia/compare/v0.12.0...v0.13.0) (2026-12-26)

### Features

* say whether comments will reach the agent ([#105](https://github.com/rvagg/marginalia/issues/105)) ([beda697](https://github.com/rvagg/marginalia/commit/beda697ee10e04d38f5d222546b13836bdd32e4f)), closes [#102](https://github.com/rvagg/marginalia/issues/102)

## [0.12.0](https://github.com/rvagg/marginalia/compare/v0.11.0...v0.12.0) (2026-12-26)

### Features

* search for a base to review against ([#101](https://github.com/rvagg/marginalia/issues/101)) ([37aed74](https://github.com/rvagg/marginalia/commit/37aed74f63b5cbb5ef887cfa47c2cc5bf3d23c4a)), closes [#77](https://github.com/rvagg/marginalia/issues/77)

## [0.11.0](https://github.com/rvagg/marginalia/compare/v0.10.0...v0.11.0) (2026-12-25)

### Features

* keep comments on hidden lines in view ([#100](https://github.com/rvagg/marginalia/issues/100)) ([e64c7be](https://github.com/rvagg/marginalia/commit/e64c7be777c255a2b41204b55f6a03285db3b696))

## [0.10.0](https://github.com/rvagg/marginalia/compare/v0.9.2...v0.10.0) (2026-12-25)

### Features

* expand hidden diff context ([#98](https://github.com/rvagg/marginalia/issues/98)) ([23df356](https://github.com/rvagg/marginalia/commit/23df3569f575fd77077ffb2348d1be454e905874)), closes [#61](https://github.com/rvagg/marginalia/issues/61)

### Bug Fixes

* show edits made in the same second as a commit ([#99](https://github.com/rvagg/marginalia/issues/99)) ([904ac69](https://github.com/rvagg/marginalia/commit/904ac69b3bbd50c7b734cab5de58ab95592e5506))

## [0.9.2](https://github.com/rvagg/marginalia/compare/v0.9.1...v0.9.2) (2026-12-25)

### Trivial Changes

* **deps:** bump hono from 4.13.23 to 4.13.28 ([#97](https://github.com/rvagg/marginalia/issues/97)) ([2c5ec72](https://github.com/rvagg/marginalia/commit/2c5ec7208d12b250b3c0d28ac7b80902b374e072))

## [0.9.1](https://github.com/rvagg/marginalia/compare/v0.9.0...v0.9.1) (2026-12-19)

### Trivial Changes

* move gutter styles to the diff2html theme, fix reply docs ([#96](https://github.com/rvagg/marginalia/issues/96)) ([1fdf61b](https://github.com/rvagg/marginalia/commit/1fdf61b9e68e17a192e132f7261999bec93e6e20)), closes [#72](https://github.com/rvagg/marginalia/issues/72) [#73](https://github.com/rvagg/marginalia/issues/73)

## [0.9.0](https://github.com/rvagg/marginalia/compare/v0.8.0...v0.9.0) (2026-12-19)

### Features

* stop an idle review after a configurable time ([#95](https://github.com/rvagg/marginalia/issues/95)) ([fd1ada0](https://github.com/rvagg/marginalia/commit/fd1ada0b8c04e46fa88d484be3e412eb2b4b794f)), closes [#92](https://github.com/rvagg/marginalia/issues/92)

## [0.8.0](https://github.com/rvagg/marginalia/compare/v0.7.0...v0.8.0) (2026-12-19)

### Features

* **ui:** highlight code blocks in comments ([#94](https://github.com/rvagg/marginalia/issues/94)) ([b718ff9](https://github.com/rvagg/marginalia/commit/b718ff9ed1a05f31a61b28c23376201b2ffa4448)), closes [#62](https://github.com/rvagg/marginalia/issues/62)

## [0.7.0](https://github.com/rvagg/marginalia/compare/v0.6.0...v0.7.0) (2026-12-19)

### Features

* show a session title and ID in the page ([#93](https://github.com/rvagg/marginalia/issues/93)) ([fac8dcc](https://github.com/rvagg/marginalia/commit/fac8dcc15239646cb86455b20dffa0d54cd30895)), closes [#91](https://github.com/rvagg/marginalia/issues/91)

## [0.6.0](https://github.com/rvagg/marginalia/compare/v0.5.1...v0.6.0) (2026-12-12)

### Features

* **ui:** show file mode changes ([#90](https://github.com/rvagg/marginalia/issues/90)) ([059246c](https://github.com/rvagg/marginalia/commit/059246cbbe45b843247906991526c736406f0590)), closes [#86](https://github.com/rvagg/marginalia/issues/86)

### Trivial Changes

* **deps-dev:** refresh npm and undici in the lockfile ([#89](https://github.com/rvagg/marginalia/issues/89)) ([d3cc7c1](https://github.com/rvagg/marginalia/commit/d3cc7c1ca9a5312c98e30bf4e545810ad0319b3a))

## [0.5.1](https://github.com/rvagg/marginalia/compare/v0.5.0...v0.5.1) (2026-12-12)

### Bug Fixes

* **ui:** keep agent status, single file comment box, tree highlight, Viewed label ([#88](https://github.com/rvagg/marginalia/issues/88)) ([95e02ba](https://github.com/rvagg/marginalia/commit/95e02ba6698758a82881c8e25d05fb4e3ca75339)), closes [#66](https://github.com/rvagg/marginalia/issues/66) [#69](https://github.com/rvagg/marginalia/issues/69) [#70](https://github.com/rvagg/marginalia/issues/70) [#75](https://github.com/rvagg/marginalia/issues/75)

## [0.5.0](https://github.com/rvagg/marginalia/compare/v0.4.0...v0.5.0) (2026-12-12)

### Features

* serve UI libraries locally and harden comment rendering ([#87](https://github.com/rvagg/marginalia/issues/87)) ([f0cd29f](https://github.com/rvagg/marginalia/commit/f0cd29fdd23fc134eaf995c06f80b51c0f0eb2a2)), closes [#60](https://github.com/rvagg/marginalia/issues/60) [#71](https://github.com/rvagg/marginalia/issues/71) [#76](https://github.com/rvagg/marginalia/issues/76)

## [0.4.0](https://github.com/rvagg/marginalia/compare/v0.3.2...v0.4.0) (2026-12-11)

### Features

* keep unsent comments and show when the review is gone ([#85](https://github.com/rvagg/marginalia/issues/85)) ([9ee608a](https://github.com/rvagg/marginalia/commit/9ee608ad4b802624cd2e796e5cbd2d569d2a9e84)), closes [#64](https://github.com/rvagg/marginalia/issues/64) [#65](https://github.com/rvagg/marginalia/issues/65)

## [0.3.2](https://github.com/rvagg/marginalia/compare/v0.3.1...v0.3.2) (2026-12-11)

### Bug Fixes

* **ui:** keep the view stable while typing during diff updates ([#84](https://github.com/rvagg/marginalia/issues/84)) ([63792df](https://github.com/rvagg/marginalia/commit/63792df428a874a2884f9866e65bf0c2acf92a6e)), closes [#67](https://github.com/rvagg/marginalia/issues/67)

## [0.3.1](https://github.com/rvagg/marginalia/compare/v0.3.0...v0.3.1) (2026-12-10)

### Bug Fixes

* explain a missing server and pace polling for large repos ([#82](https://github.com/rvagg/marginalia/issues/82)) ([bb8bbaa](https://github.com/rvagg/marginalia/commit/bb8bbaa6360fb1ab5167893e2d7a9adeea1c129e))

## [0.3.0](https://github.com/rvagg/marginalia/compare/v0.2.0...v0.3.0) (2026-12-10)

### Features

* require a token for browsers on other machines ([#80](https://github.com/rvagg/marginalia/issues/80)) ([69bbe42](https://github.com/rvagg/marginalia/commit/69bbe427be7f8bf6616118d851f94d607409ab7e)), closes [#59](https://github.com/rvagg/marginalia/issues/59)

## [0.2.0](https://github.com/rvagg/marginalia/compare/v0.1.2...v0.2.0) (2026-12-05)

### Features

* comment on a range of lines ([cd92146](https://github.com/rvagg/marginalia/commit/cd9214646262094b7779f47c0e813ee2f0e066c3))
* keep review threads for the session ([1547ef7](https://github.com/rvagg/marginalia/commit/1547ef7b32651dad0b726172257ceac1adfb1fe4))
* tell agents which version a comment's line belongs to ([cc3a241](https://github.com/rvagg/marginalia/commit/cc3a241a6d77cb372e78aa3e15d1a4eddeac148c))
* **ui:** comments panel and minimized threads ([1a3a439](https://github.com/rvagg/marginalia/commit/1a3a43999b9c3297f53e046349f23bfef8a044ec))
* **ui:** file tree pane and phone header ([7a6f602](https://github.com/rvagg/marginalia/commit/7a6f60225c3f235ab92258abd076f6cc61027988))
* **ui:** GitHub file order, line grouping and file header ([0b02cdc](https://github.com/rvagg/marginalia/commit/0b02cdcac35ca1800e42924c6593ffa4ae291029))
* **ui:** GitHub-style comment box and thread cards ([584fa02](https://github.com/rvagg/marginalia/commit/584fa02cf17e07fce0dcc972be0cdc4b4c36b5a7))
* **ui:** render comments as GitHub renders markdown ([0ddf847](https://github.com/rvagg/marginalia/commit/0ddf847b24ddc210bac6c5f9219783a8f4516568))

### Bug Fixes

* harden review threads after branch review ([da320f4](https://github.com/rvagg/marginalia/commit/da320f4c422afd1fbecb798dad7262b0f0019ad9))
* **ui:** further round of hardening ([69e8529](https://github.com/rvagg/marginalia/commit/69e852962318a310cfb974eac42744799d91788c))

### Trivial Changes

* refresh README content ([9551ace](https://github.com/rvagg/marginalia/commit/9551ace9b96e3eb23c370eea04fbea50ff9f363a))
* refresh README screenshot ([daeec8f](https://github.com/rvagg/marginalia/commit/daeec8f2f45e776ebc00dadd26723b28080bda8a))
* rework README intro and note channel limits ([39536ca](https://github.com/rvagg/marginalia/commit/39536cad8209bf62c07753e7012c3777af6eab55))
* **ui:** match GitHub's diff palette and gutter ([e048adb](https://github.com/rvagg/marginalia/commit/e048adbe86d7105c52e1e2fcad30c140431d28da))

## [0.1.2](https://github.com/rvagg/marginalia/compare/v0.1.1...v0.1.2) (2026-12-05)

### Bug Fixes

* **ui:** keep comments on their line across re-renders ([#57](https://github.com/rvagg/marginalia/issues/57)) ([527e9f0](https://github.com/rvagg/marginalia/commit/527e9f0c33d3289d2afd69b528841974c85c45cf)), closes [#21](https://github.com/rvagg/marginalia/issues/21)

## [0.1.1](https://github.com/rvagg/marginalia/compare/v0.1.0...v0.1.1) (2026-12-04)

### Trivial Changes

* **deps-dev:** bump semantic-release from 25.0.9 to 26.0.1 ([#55](https://github.com/rvagg/marginalia/issues/55)) ([b7c6f8d](https://github.com/rvagg/marginalia/commit/b7c6f8d7ff1cac5904965bb172c167ace5af8a90))
* **deps:** bump actions/setup-node ([#52](https://github.com/rvagg/marginalia/issues/52)) ([7ceb469](https://github.com/rvagg/marginalia/commit/7ceb46940949ae8ce9178a170eccf438ec2c77db))
* **deps:** bump the npm-minor-patch group across 1 directory with 5 updates ([#53](https://github.com/rvagg/marginalia/issues/53)) ([9d1bb2f](https://github.com/rvagg/marginalia/commit/9d1bb2ff6fd2f9e41e8e76e15385eb44be6e6bbf))
* run depsound from workflow_run ([#56](https://github.com/rvagg/marginalia/issues/56)) ([5ba0d41](https://github.com/rvagg/marginalia/commit/5ba0d419dd6cdd1111af9c41a43c46ec50a222d0))

## [0.1.0](https://github.com/rvagg/marginalia/compare/v0.0.29...v0.1.0) (2026-12-04)

### Features

* review against a base ref ([#51](https://github.com/rvagg/marginalia/issues/51)) ([6264c71](https://github.com/rvagg/marginalia/commit/6264c7121db78602d4c31f056301276fe886832f)), closes [#20](https://github.com/rvagg/marginalia/issues/20) [#23](https://github.com/rvagg/marginalia/issues/23)

### Trivial Changes

* **no-release:** don't release for devDep and Actions bumps ([#50](https://github.com/rvagg/marginalia/issues/50)) ([94f4e98](https://github.com/rvagg/marginalia/commit/94f4e98292045091cf5062b271c480156fc8b46a))

## [0.0.29](https://github.com/rvagg/marginalia/compare/v0.0.28...v0.0.29) (2026-12-04)

### Trivial Changes

* **deps:** bump the github-actions-minor-patch group with 2 updates ([#48](https://github.com/rvagg/marginalia/issues/48)) ([3032c0a](https://github.com/rvagg/marginalia/commit/3032c0a8267555856f6f6c50c7aa6d5d3784ce31))

## [0.0.28](https://github.com/rvagg/marginalia/compare/v0.0.27...v0.0.28) (2026-12-04)

### Bug Fixes

* **diff:** seed temp index from the real index ([#49](https://github.com/rvagg/marginalia/issues/49)) ([68a3905](https://github.com/rvagg/marginalia/commit/68a3905c38be60934a02c15be00da7bcd7be7159))

## [0.0.27](https://github.com/rvagg/marginalia/compare/v0.0.26...v0.0.27) (2026-12-01)

### Trivial Changes

* **deps:** bump cross-spawn from 7.0.6 to 7.1.2 ([#44](https://github.com/rvagg/marginalia/issues/44)) ([590122e](https://github.com/rvagg/marginalia/commit/590122e966f66ee2155d6ef45d3eb9610e41aa2a))

## [0.0.26](https://github.com/rvagg/marginalia/compare/v0.0.25...v0.0.26) (2026-12-01)

### Trivial Changes

* **deps:** bump hono from 4.12.32 to 4.13.23 ([#42](https://github.com/rvagg/marginalia/issues/42)) ([7724536](https://github.com/rvagg/marginalia/commit/77245369feb82e052668bb80b8c5be782a682e60))

## [0.0.25](https://github.com/rvagg/marginalia/compare/v0.0.24...v0.0.25) (2026-12-01)

### Trivial Changes

* **deps:** bump @hono/node-server from 2.0.12 to 2.1.11 ([#45](https://github.com/rvagg/marginalia/issues/45)) ([1327a97](https://github.com/rvagg/marginalia/commit/1327a9778ac869d8f84d4d490056cc329eb958f0))

## [0.0.24](https://github.com/rvagg/marginalia/compare/v0.0.23...v0.0.24) (2026-12-01)

### Trivial Changes

* **deps:** bump zod from 4.6.5 to 4.6.7 ([#46](https://github.com/rvagg/marginalia/issues/46)) ([76301fc](https://github.com/rvagg/marginalia/commit/76301fc2f77a1ccf4091ce13ada0c91ae3d5f63f))

## [0.0.23](https://github.com/rvagg/marginalia/compare/v0.0.22...v0.0.23) (2026-12-01)

### Trivial Changes

* **deps:** bump ws from 8.22.0 to 8.23.0 ([#47](https://github.com/rvagg/marginalia/issues/47)) ([e29b715](https://github.com/rvagg/marginalia/commit/e29b7156279c18772117a8a4cee2285133c0147d))

## [0.0.22](https://github.com/rvagg/marginalia/compare/v0.0.21...v0.0.22) (2026-12-01)

### Trivial Changes

* **deps:** bump @modelcontextprotocol/sdk from 1.30.0 to 1.32.0 ([#37](https://github.com/rvagg/marginalia/issues/37)) ([0aef1b7](https://github.com/rvagg/marginalia/commit/0aef1b7c55b20698e4391953d2c27db92aa48266))

## [0.0.21](https://github.com/rvagg/marginalia/compare/v0.0.20...v0.0.21) (2026-12-01)

### Trivial Changes

* **deps-dev:** bump js-yaml from 4.3.0 to 4.3.2 ([#28](https://github.com/rvagg/marginalia/issues/28)) ([5ef065f](https://github.com/rvagg/marginalia/commit/5ef065f1016b6de146607b8661a1d5473654bede))

## [0.0.20](https://github.com/rvagg/marginalia/compare/v0.0.19...v0.0.20) (2026-12-01)

### Trivial Changes

* **deps-dev:** bump handlebars from 4.7.9 to 4.7.10 ([#35](https://github.com/rvagg/marginalia/issues/35)) ([40a8b29](https://github.com/rvagg/marginalia/commit/40a8b2931cca2f6e06226514392c16a8e9a767be))

## [0.0.19](https://github.com/rvagg/marginalia/compare/v0.0.18...v0.0.19) (2026-12-01)

### Trivial Changes

* **deps:** bump undici ([#39](https://github.com/rvagg/marginalia/issues/39)) ([46a5ff1](https://github.com/rvagg/marginalia/commit/46a5ff1ca8a6b2de441ce3c67b49ebd071996808))

## [0.0.18](https://github.com/rvagg/marginalia/compare/v0.0.17...v0.0.18) (2026-12-01)

### Trivial Changes

* **deps:** bump fast-uri from 3.1.4 to 3.1.9 ([#38](https://github.com/rvagg/marginalia/issues/38)) ([d4c57f7](https://github.com/rvagg/marginalia/commit/d4c57f7fa2f5c5e23605dcad9c5d525bea23ef2e))

## [0.0.17](https://github.com/rvagg/marginalia/compare/v0.0.16...v0.0.17) (2026-12-01)

### Trivial Changes

* **deps:** bump ip-address from 10.3.1 to 10.7.5 ([#40](https://github.com/rvagg/marginalia/issues/40)) ([378612f](https://github.com/rvagg/marginalia/commit/378612f1f58c760de3750be0717a46183eef1f7a))

## [0.0.16](https://github.com/rvagg/marginalia/compare/v0.0.15...v0.0.16) (2026-12-01)

### Trivial Changes

* **deps:** bump proxy-addr from 2.0.7 to 2.0.8 ([#34](https://github.com/rvagg/marginalia/issues/34)) ([15be57f](https://github.com/rvagg/marginalia/commit/15be57ff2ac64481204851cc11ec28ed94713d5d))

## [0.0.15](https://github.com/rvagg/marginalia/compare/v0.0.14...v0.0.15) (2026-12-01)

### Trivial Changes

* **deps:** bump body-parser from 2.3.0 to 2.4.0 ([#41](https://github.com/rvagg/marginalia/issues/41)) ([8e907d8](https://github.com/rvagg/marginalia/commit/8e907d8f26e9d52114580d18dd8ed3011aa2126b))

## [0.0.14](https://github.com/rvagg/marginalia/compare/v0.0.13...v0.0.14) (2026-12-01)

### Trivial Changes

* **deps:** bump the npm-minor-patch group across 1 directory with 7 updates ([#30](https://github.com/rvagg/marginalia/issues/30)) ([cfdeb4b](https://github.com/rvagg/marginalia/commit/cfdeb4b90ef0d2df56d301af6966ef507d3e4d93))

## [0.0.13](https://github.com/rvagg/marginalia/compare/v0.0.12...v0.0.13) (2026-12-01)

### Trivial Changes

* **deps:** bump the github-actions-minor-patch group across 1 directory with 3 updates ([#33](https://github.com/rvagg/marginalia/issues/33)) ([204f7f8](https://github.com/rvagg/marginalia/commit/204f7f84951bc9816fd805e2274d9ca5a5a58acf))

## [0.0.12](https://github.com/rvagg/marginalia/compare/v0.0.11...v0.0.12) (2026-08-22)

### Bug Fixes

* **mcp:** exit when parent stdio disconnects ([32e46c8](https://github.com/rvagg/marginalia/commit/32e46c849b4be8267d778c2090865e0959b2f077))

## [0.0.11](https://github.com/rvagg/marginalia/compare/v0.0.10...v0.0.11) (2026-08-06)

### Bug Fixes

* **mcp:** acknowledge comments by message ID ([#16](https://github.com/rvagg/marginalia/issues/16)) ([13271d2](https://github.com/rvagg/marginalia/commit/13271d2590d71fa40e606fe0b33fb5801bfee2a2))

## [0.0.10](https://github.com/rvagg/marginalia/compare/v0.0.9...v0.0.10) (2026-07-30)

### Trivial Changes

* add repo ([#11](https://github.com/rvagg/marginalia/issues/11)) ([fa1f88e](https://github.com/rvagg/marginalia/commit/fa1f88e24ce7b03f5e658519805d8324a3ac6204))

## [0.0.9](https://github.com/rvagg/marginalia/compare/v0.0.8...v0.0.9) (2026-07-30)

### Trivial Changes

* **deps:** bump ip-address and express-rate-limit ([#9](https://github.com/rvagg/marginalia/issues/9)) ([03abef3](https://github.com/rvagg/marginalia/commit/03abef3be6f5faf61923145d4f301e0d24b19854))

## [0.0.8](https://github.com/rvagg/marginalia/compare/v0.0.7...v0.0.8) (2026-07-30)

### Trivial Changes

* **deps:** bump @hono/node-server from 1.19.11 to 2.0.12 ([#8](https://github.com/rvagg/marginalia/issues/8)) ([ff64313](https://github.com/rvagg/marginalia/commit/ff643130b324fabfb4b1080af10d8d34c7d6d734))

## [0.0.7](https://github.com/rvagg/marginalia/compare/v0.0.6...v0.0.7) (2026-07-30)

### Trivial Changes

* **deps:** bump body-parser from 2.2.2 to 2.3.0 ([#7](https://github.com/rvagg/marginalia/issues/7)) ([e1e5f49](https://github.com/rvagg/marginalia/commit/e1e5f4909b6be1e4ec6b8d07fe657ab459633e44))

## [0.0.6](https://github.com/rvagg/marginalia/compare/v0.0.5...v0.0.6) (2026-07-30)

### Trivial Changes

* **deps-dev:** bump @semantic-release/changelog from 6.0.3 to 7.0.0 ([#6](https://github.com/rvagg/marginalia/issues/6)) ([8b53cd3](https://github.com/rvagg/marginalia/commit/8b53cd39a00c3f920d39f0c5e654659a2e2e3382))

## [0.0.5](https://github.com/rvagg/marginalia/compare/v0.0.4...v0.0.5) (2026-07-30)

### Trivial Changes

* **deps-dev:** bump @semantic-release/git from 10.0.1 to 11.0.1 ([#5](https://github.com/rvagg/marginalia/issues/5)) ([3cf584c](https://github.com/rvagg/marginalia/commit/3cf584cc2ebfb65cce7c2c3b86393d3df35f6097))

## [0.0.4](https://github.com/rvagg/marginalia/compare/v0.0.3...v0.0.4) (2026-07-30)

### Trivial Changes

* **deps:** bump fast-uri from 3.1.0 to 3.1.4 ([#3](https://github.com/rvagg/marginalia/issues/3)) ([82bdfc2](https://github.com/rvagg/marginalia/commit/82bdfc2d3e846b5afefbc621f56558db0c294c6f))
* **deps:** bump hono from 4.12.9 to 4.12.32 ([#4](https://github.com/rvagg/marginalia/issues/4)) ([65801ce](https://github.com/rvagg/marginalia/commit/65801ce8b58f0e1ee0e75c7743b68378453c60f7))

## [0.0.3](https://github.com/rvagg/marginalia/compare/v0.0.2...v0.0.3) (2026-07-30)

### Trivial Changes

* **deps:** bump @hono/node-server and @modelcontextprotocol/sdk ([#2](https://github.com/rvagg/marginalia/issues/2)) ([c1bc7ee](https://github.com/rvagg/marginalia/commit/c1bc7ee8fdf6f597571346fa0f55a88ffc97954e))

## [0.0.2](https://github.com/rvagg/marginalia/compare/v0.0.1...v0.0.2) (2026-07-30)

### Trivial Changes

* **deps:** bump the github-actions-minor-patch group with 2 updates ([#1](https://github.com/rvagg/marginalia/issues/1)) ([43b6ad0](https://github.com/rvagg/marginalia/commit/43b6ad0a1e3d0abbc9ad17730d9c9fe23fa934af))
