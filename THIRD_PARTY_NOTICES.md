# Third-party notices

The release files `apexdiag.wasm`, `apexdiag.mjs` and `stdlib.json` contain the components below. The full licence texts are in [`licenses/`](licenses/). Each release also has `THIRD_PARTY_NOTICES.txt`, which adds the OpenJDK `legal/` notices of the JDK modules in that build, and `bom.json`, which lists every embedded class with its source file and licence.

The code in this repository (the Java layer in `engine/`, the scripts, the standard-library patches and the tests) is MIT-licensed; see [`LICENSE`](LICENSE).

This project is not affiliated with or endorsed by Salesforce, Inc. or Oracle Corporation. "Salesforce" and "Apex" are trademarks of Salesforce, Inc.

| Component | Where it is | Licence | Text |
| --- | --- | --- | --- |
| Jorje, Salesforce's Apex compiler (classes of `apex-jorje-lsp.jar`), and its `StandardApexLibrary` stubs | `apexdiag.wasm`, `stdlib.json` | BSD-3-Clause, Copyright (c) 2025 Salesforce, Inc., as the licence of the salesforcedx-vscode repository that distributes the jar (the jar carries no licence file of its own) | [`licenses/Jorje-salesforcedx-vscode-BSD-3-Clause.txt`](licenses/Jorje-salesforcedx-vscode-BSD-3-Clause.txt) |
| Salesforce apex-language-support standard library (merged stubs) | `stdlib.json` | BSD-3-Clause, Copyright (c) 2025 Salesforce, Inc. | [`licenses/apex-language-support-BSD-3-Clause.txt`](licenses/apex-language-support-BSD-3-Clause.txt) |
| Guava 31.0.1 and failureaccess 1.0.1 (inside the Jorje jar) | `apexdiag.wasm` | Apache-2.0 | [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt) |
| ANTLR 3 runtime 3.5.3 (inside the Jorje jar) | `apexdiag.wasm` | BSD-3-Clause, Copyright (c) 2013 Terence Parr | [`licenses/ANTLR3-BSD-3-Clause.txt`](licenses/ANTLR3-BSD-3-Clause.txt) |
| ASM (inside the Jorje jar) | `apexdiag.wasm` | BSD-3-Clause, Copyright (c) 2000-2011 INRIA, France Telecom | [`licenses/ASM-BSD-3-Clause.txt`](licenses/ASM-BSD-3-Clause.txt) |
| Checker Framework qualifiers (inside the Jorje jar) | `apexdiag.wasm` | MIT, Copyright 2004-present by the Checker Framework developers | [`licenses/Checker-Framework-qual-MIT.txt`](licenses/Checker-Framework-qual-MIT.txt) |
| JSR-305 annotations 3.0.2 (inside the Jorje jar) | `apexdiag.wasm` | Apache-2.0, as declared in the artifact's Maven pom | [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt) |
| GraalVM Community: Substrate VM and Web Image runtime, and the Web Image JavaScript runtime | `apexdiag.wasm`, `apexdiag.mjs` | GPL-2.0 with the Classpath Exception, Copyright (c) Oracle and/or its affiliates | [`licenses/GPL-2.0-with-Classpath-Exception.txt`](licenses/GPL-2.0-with-Classpath-Exception.txt) |
| OpenJDK class library (labsjdk CE 25.0.5.1+2-jvmci-25.6-b29) | `apexdiag.wasm` | GPL-2.0 with the Classpath Exception, plus the third-party notices of the JDK modules in the image (in `THIRD_PARTY_NOTICES.txt` of each release) | [`licenses/GPL-2.0-with-Classpath-Exception.txt`](licenses/GPL-2.0-with-Classpath-Exception.txt) |
| JVMCI type data (`jdk.vm.ci.meta`: `JavaKind`, `MetaUtil`, `DeoptimizationReason`, `DeoptimizationAction`; enum constants and class names only, no compiled code) | `apexdiag.wasm` | GPL-2.0-only, **without** the Classpath Exception; pending counsel review (see "Licences" in the README and `bom.md`) | [`licenses/GPL-2.0-with-Classpath-Exception.txt`](licenses/GPL-2.0-with-Classpath-Exception.txt) (the GPLv2 text) |
| GraalVM SDK and Web Image API (`org.graalvm.nativeimage`, `org.graalvm.webimage.api`, ...) | `apexdiag.wasm` | Universal Permissive License 1.0 | [`licenses/UPL-1.0.txt`](licenses/UPL-1.0.txt) |
| Jimfs 1.3.0 and Guava 33.4.8, shaded into Web Image | `apexdiag.wasm` | Apache-2.0 | [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt) |

## Corresponding source of the GPL parts

The GraalVM and OpenJDK parts are under GPL-2.0 with the Classpath Exception. Their complete corresponding source is attached to every release as archives of the exact commits used (`source-graal-*.tar.gz`, `source-labs-openjdk-*.tar.gz`, `source-mx-*.tar.gz`), next to this repository's own source and build script. See "Licences" in the [README](README.md).
