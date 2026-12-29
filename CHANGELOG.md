# Changelog

## [1.2.0](https://github.com/khromov/sketchpad-3d-model-mcp/compare/v1.1.1...v1.2.0) (2026-12-29)


### Features

* link to the setup guide when the server is started in a terminal ([a500e9a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a500e9a88c3cfbc5386f7e59a466cbbc7b336084))
* link to the setup guide when the server is started in a terminal ([dcad1f6](https://github.com/khromov/sketchpad-3d-model-mcp/commit/dcad1f6900e5b1862b2de139b58197495a076afa))


### Bug Fixes

* do not say that a version was never tested when its result is no longer kept ([9337c9a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/9337c9a8d20b98a40776b0e86b230ae9efb9d062))
* show the picture while a view in the chat waits to be seen, and not a spinner ([9122939](https://github.com/khromov/sketchpad-3d-model-mcp/commit/9122939fbc716d18703651c7788f97a8d47b7139))
* **viewer:** add the right version when the one that was picked could not be shown ([8f399bc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/8f399bc15c8a43c8439242a40cf84ce5f39cf279))
* **viewer:** draw again when the browser gives the graphics card back ([fd8cae8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fd8cae89ac35a6e2ebbe3bc97e6c7073a74b6ccb))
* **viewer:** keep the labels of the setup out of the force test's result ([dc4ade7](https://github.com/khromov/sketchpad-3d-model-mcp/commit/dc4ade7a364060fd4c9d54deb47d7c59f2f34a0d))
* **viewer:** keep the table on the version that was picked last ([78335aa](https://github.com/khromov/sketchpad-3d-model-mcp/commit/78335aa9ee401276abf89a1459c3af8578f978e8))


### Performance Improvements

* draw previews only when something changes, and load them when they are seen ([30f6e69](https://github.com/khromov/sketchpad-3d-model-mcp/commit/30f6e69b0a7717e0b016e535fdc452a08b7149e1))
* load a model in the chat only once its view has been on screen ([cfc8533](https://github.com/khromov/sketchpad-3d-model-mcp/commit/cfc85334b63fbf82b29332c134225ee4f815faea))
* **viewer:** draw a frame only when something has changed ([fc1e1d9](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fc1e1d96dfac6482dacce4a65c9727294685e7f4))

## [1.1.1](https://github.com/khromov/sketchpad-3d-model-mcp/compare/v1.1.0...v1.1.1) (2026-12-29)


### Bug Fixes

* keep a new model for the chat view, and clean up all that is old ([b4f1e2f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/b4f1e2fe6066d27ab1e1290322c8f5ca5ecfed45))
* show models in the chat when the client runs two copies of the server ([e19e423](https://github.com/khromov/sketchpad-3d-model-mcp/commit/e19e423776958626fc2478ba6027f4292878f841))
* show models in the chat when the client runs two copies of the server ([bf05098](https://github.com/khromov/sketchpad-3d-model-mcp/commit/bf05098c078fee992a7f0a6c5aaac0a11e9792c3))

## [1.1.0](https://github.com/khromov/sketchpad-3d-model-mcp/compare/v1.0.1...v1.1.0) (2026-12-29)


### Features

* add library_docs, an offline lookup of BOSL2's modules ([44ff3fc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/44ff3fcb5a61e609d45d73579787b8000c436b2c))
* look up BOSL2 offline, and read the code of earlier versions ([0fa16df](https://github.com/khromov/sketchpad-3d-model-mcp/commit/0fa16dfaa296a1b5de46522c7ae31c195b14a909))
* put several separate objects on the table with one show_with_model call ([f9a52bc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f9a52bc974a8ad7520ca1249a880df2fdc27fa12))
* read the code of earlier versions with stress_setup ([97eef7b](https://github.com/khromov/sketchpad-3d-model-mcp/commit/97eef7be50d76f191fe2006585ffccdb487470f8))
* say that a render is one rigid body on the table, and when it has several solids ([d872e6c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/d872e6cb0970890a166ea5364e9ea6cb361d7809))
* show models in 3D in the chat, in clients that support MCP Apps ([f0fd50a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f0fd50ac3df4168ce93f0a19feee365488943e87))
* show models in 3D in the chat, in clients that support MCP Apps ([6d00283](https://github.com/khromov/sketchpad-3d-model-mcp/commit/6d00283cc537ead4a0021e384d0b81650fe93055))


### Bug Fixes

* do not give an old version the force test of a newer one once it was looked at ([81ae2e5](https://github.com/khromov/sketchpad-3d-model-mcp/commit/81ae2e5b8ed9c243d713e65023fda05d64addf24))
* do not lose what is added to the table during a drag or while it is being set ([8d41c43](https://github.com/khromov/sketchpad-3d-model-mcp/commit/8d41c43842e2a5b65b47709e196994eb1d1daf14))
* do not return the code of an earlier version when it is over 2 MiB ([d9a4f6c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/d9a4f6cc4c95e374c91fa631b9fcd4a2bbd0b89d))
* do not say that solids do not touch when OpenSCAD only did not join them ([a7dfc17](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a7dfc1757c61e30192e98e1e6b9f00d748acdbd1))
* find screw() when library_docs is asked for "M3 screw" ([bfa670f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/bfa670f6d36968fa105711bb394c5b523241adfb))
* give every tool an input schema that is valid JSON Schema 2020-12 ([386ddbf](https://github.com/khromov/sketchpad-3d-model-mcp/commit/386ddbf9df48c8a9b2281ba8cdb32dd10f045bbb))
* go on saying why a version is not on the table when the table is cleared ([b6aae94](https://github.com/khromov/sketchpad-3d-model-mcp/commit/b6aae9453db3ce3b56aabe07cb324a4aba413eb7))
* keep the size and the help readable in a narrow chat ([26090ab](https://github.com/khromov/sketchpad-3d-model-mcp/commit/26090ab435951de298976c1f8782400c5522d84f))
* let a swipe over the model in the chat scroll the chat ([0264569](https://github.com/khromov/sketchpad-3d-model-mcp/commit/02645696fe8a91d65f1da14bb6056d0b4418c876))
* link tools to the view in the chat only for clients that have it ([0f55be8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/0f55be8e7a3292d8d5888680e372c989f050fb0d))
* name the maintainer as the author of the npm package and the Claude Desktop extension ([757eb5b](https://github.com/khromov/sketchpad-3d-model-mcp/commit/757eb5bba9cce12e201ff22f3060091451044321))
* name the maintainer as the author of the npm package and the extension ([c1c51a8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/c1c51a85bcaa02d3973815ca296b9a08b05d916c))
* name what show_with_model put beside the model as its list does ([2c18e2a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/2c18e2af56f52ee32c0134bb45a578a00370f5dc))
* read on where BOSL2's doc comments have a slash too many ([57bf148](https://github.com/khromov/sketchpad-3d-model-mcp/commit/57bf1481d569ee296614c9cf7f6d1f789b6de031))
* refuse an OFF mesh whose counts or faces cannot be right ([6c02610](https://github.com/khromov/sketchpad-3d-model-mcp/commit/6c026105129c74e98833c439d58b6f4d010fa8c4))
* reset a copy to its own place when the first one is gone from the table ([32853a3](https://github.com/khromov/sketchpad-3d-model-mcp/commit/32853a3f8452e9fd2e7baf1b8cfbcac339f411e6))
* say which folder an earlier version's file was in ([ceede79](https://github.com/khromov/sketchpad-3d-model-mcp/commit/ceede79e8fac4b9e1240b9fc6b5e5a86c6465c07))
* separate objects on the Try it table, valid tool schemas and adds that went missing ([e760d9c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/e760d9c3c3e9b4cf011830679d6b7f31ee632464))
* show objects with the version they were checked with ([f9ae016](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f9ae0168fbc728780faabf2b7548b5659d8419c2))
* test an object that the model holds where it is, also after it lay beside the model ([671d652](https://github.com/khromov/sketchpad-3d-model-mcp/commit/671d652551eb23e6efa77dceec1d177c6a63e034))
* **viewer:** copy what is still on the table while another version loads or is refused ([cd98a9c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/cd98a9c2788888d8258975d63a474afb47213c17))
* **viewer:** keep copies from the history bare after a reload ([eb42a58](https://github.com/khromov/sketchpad-3d-model-mcp/commit/eb42a58f0015e3fc015325326f594c312948ec36))
* **viewer:** keep the place of the AI's objects free when a page opens ([b02b36d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/b02b36dc42ef773b8f5fe8ecb6bfcabf457ef5c9))
* **viewer:** keep the same things on the Try it table in every browser ([8ecf372](https://github.com/khromov/sketchpad-3d-model-mcp/commit/8ecf3727565917ba2cc1cb50622283580b59a82f))
* **viewer:** keep the same things on the Try it table in every browser ([677599d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/677599d4a3c535798b14a1fdc61a0f777be4e766))
* **viewer:** leave a model off the table when it is rendered again ([cded049](https://github.com/khromov/sketchpad-3d-model-mcp/commit/cded0490d40a71ceba5b78f8b2d9acef3b4a6984))
* **viewer:** put the model back on the table with the objects shown around it ([39bd9b4](https://github.com/khromov/sketchpad-3d-model-mcp/commit/39bd9b456d94a2c6dc595ef335b944bd5cb50203))
* **viewer:** take no copy of an object that the AI has just replaced ([fefe662](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fefe6625d3275f780dd9e1f9e3ae495acc2f28f0))
* **viewer:** take what the table refuses off the list, and go on saying why ([2c4ffcc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/2c4ffcc683e5b9eaa16fb7463cfd90507dfb6529))
* **viewer:** turn off the Add buttons when hidden copies fill the table ([1102d8f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/1102d8fc12bd1e3832591b67d1bc5db8cc4dd6b3))

## [1.0.1](https://github.com/khromov/sketchpad-3d-model-mcp/compare/v1.0.0...v1.0.1) (2026-12-28)


### Bug Fixes

* ask OpenSCAD for its version again when it could not start ([d0dbc99](https://github.com/khromov/sketchpad-3d-model-mcp/commit/d0dbc99367197a2326b1a0e9da9783fb5ece3974))
* do not throw a held thing from side to side when the pointer is at the horizon ([9ceb4dd](https://github.com/khromov/sketchpad-3d-model-mcp/commit/9ceb4dd1d9f1fbf57fb431abaf08a3c449820fd7))
* findings of the pre-release correctness review ([8a259f5](https://github.com/khromov/sketchpad-3d-model-mcp/commit/8a259f515e95d7a65bb20761cbf00c4cf8761920))
* keep a line of an echoed string that reads like one of OpenSCAD's own ([96124af](https://github.com/khromov/sketchpad-3d-model-mcp/commit/96124afef23881a821c95cdd86e39659b7f85f8e))
* keep copies, loose objects and the problem on show right on the Try it table ([f23e6fc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f23e6fc093875ce665c7924f252ef3dd6135e6a8))
* keep what the user set up in the viewer while a table test ran ([57347de](https://github.com/khromov/sketchpad-3d-model-mcp/commit/57347deec60f9de018c45fe054491ebd6d08478b))
* pass the answer for a narrow gap on along its row only, and limit the checks ([965afb2](https://github.com/khromov/sketchpad-3d-model-mcp/commit/965afb25faab02ca6712a6593160053adeebcdfa))
* take "." and ".." at the end of an export path for the folder ([c516dfd](https://github.com/khromov/sketchpad-3d-model-mcp/commit/c516dfd3439e357034a4ea74c713ee4569fc0dd1))

## [1.0.0](https://github.com/khromov/sketchpad-3d-model-mcp/compare/v1.0.0...v1.0.0) (2026-12-28)


### ⚠ BREAKING CHANGES

* an installed OpenSCAD is no longer used (OPENSCAD_PATH, OPENSCAD_ENGINE and OPENSCAD_WORK_DIR are ignored), and render's colorscheme option and AMF/PDF export are removed.
* the npm package is now sketchpad-3d-model-mcp (npx -y sketchpad-3d-model-mcp); versioning restarts at 1.0.0.

### Features

* add sourced material data for the physics lab ([79cbf48](https://github.com/khromov/sketchpad-3d-model-mcp/commit/79cbf48912d16caacdb9a5e47b4bc43fd403ea58))
* fast Manifold engine, correct previews, model facts, BOSL2 and safer exports ([8e78269](https://github.com/khromov/sketchpad-3d-model-mcp/commit/8e7826975d08d08666c06d7474bcba40552ac61e))
* force test setup, state, picture and report ([4c96c6d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/4c96c6dc748e8ecc62761e70687879d0a6966898))
* Model, Table and Stress modes in the viewer ([711cdb7](https://github.com/khromov/sketchpad-3d-model-mcp/commit/711cdb737357e06911ca12814db3f26f741647b9))
* name weak spots without condemning the whole part, and refuse places that slipped off a face ([889a2e5](https://github.com/khromov/sketchpad-3d-model-mcp/commit/889a2e5f05b33235f128fd34576c4d9d13cd6891))
* percent sign in picture labels, and no sag forecast for parts that break ([f7b3f24](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f7b3f24e4266b75b08fcce6f772c1ecdaab1da9a))
* physics lab with a table simulation, a force test and fit checks ([5f047e0](https://github.com/khromov/sketchpad-3d-model-mcp/commit/5f047e0e53e3f9ca85e9d85506d3c5bd609f73a0))
* physics_test, stress_test and stress_setup tools, and the viewer's lab endpoints ([e6125f8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/e6125f89b3b034162a5920a538f9aadb235b2882))
* remove native OpenSCAD support ([375a02f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/375a02f5af80721713765161a69136f15e18fa7f))
* rename to Sketchpad 3D (npm: sketchpad-3d-model-mcp) ([dedaa8e](https://github.com/khromov/sketchpad-3d-model-mcp/commit/dedaa8e4e23a71ae92e1b76161aac0e5a96a56b1))
* renderer improvements: near-plane clipping, sliver performance, transparency ([1c1587f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/1c1587ffa92d3da17d313979705994fcba7f70b7))
* select faces of a model by side, point or box ([2878c80](https://github.com/khromov/sketchpad-3d-model-mcp/commit/2878c80c69f2fcbad5b5c804eca5b3cdfc72231f))
* show transparent colours in previews ([aaad362](https://github.com/khromov/sketchpad-3d-model-mcp/commit/aaad3624246375ed07e0f288b8409b33d0be75f0))
* show_with_model puts other objects with the model and checks whether they fit ([23312c6](https://github.com/khromov/sketchpad-3d-model-mcp/commit/23312c66ce2c7fdc35ed813d83db9003f3956c70))
* show_with_model says when the viewer's table cannot take an object ([ece73b2](https://github.com/khromov/sketchpad-3d-model-mcp/commit/ece73b2fbaa0ff5b59373bf7b09f3a3817db4771))
* Stress mode in the viewer: hold and load faces, see bending, sag and weak spots ([57b7269](https://github.com/khromov/sketchpad-3d-model-mcp/commit/57b726931f99153bf839886236ecce32cab361ae))
* support Bun 1.5.0 and newer, with a Node/Bun parity check ([a1eb5e1](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a1eb5e17a6a9a5639ad0d0552c4d6a9f4a650a23))
* support Bun 1.5.0 and newer, with a Node/Bun parity check ([a0da6e0](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a0da6e0e1c3c9cef5d274b801a9b151baa8fafb6))
* switch_viewer_tab lets the AI change the viewer's tab, and tests no longer do ([afed601](https://github.com/khromov/sketchpad-3d-model-mcp/commit/afed601322371cb29732c46aab1faea9dfa40f65))
* table physics with headless stand, tip, push and drop tests ([a443c71](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a443c71a721909935f9a0701e33c4a3a9484f554))
* use OpenSCAD's official WebAssembly build ([652c13c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/652c13c5a7146efb086f72fac650ca6b5b2fb069))
* use OpenSCAD's official WebAssembly build ([d2700b3](https://github.com/khromov/sketchpad-3d-model-mcp/commit/d2700b3ae2c4dae0e5e2ac21f05c0e016a4260d1))
* **viewer:** attach parts to the floor, walls or ceiling, and reset the view and the objects ([d59fe7a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/d59fe7a3408f9f5d645e1291e1fce9a75ac11b38))
* **viewer:** middle-drag pans; view controls behind a "?" box ([12bc99b](https://github.com/khromov/sketchpad-3d-model-mcp/commit/12bc99b2dac703b8a7424a3bb8eec66e859074c6))
* **viewer:** open models in slicers as 3MF, with colours ([066f574](https://github.com/khromov/sketchpad-3d-model-mcp/commit/066f57481d659e49023efcbce569621e4b50eebb))
* **viewer:** play with models on a wooden table ([edc070d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/edc070d84ddd80ee2a0c03a49263c2eb0331df90))
* **viewer:** read-only code view with OpenSCAD highlighting ([101bfbe](https://github.com/khromov/sketchpad-3d-model-mcp/commit/101bfbefed1f48a55275d14cf42993928c356364))
* **viewer:** rebuild the browser viewer with Vite and Svelte 5 ([03a8201](https://github.com/khromov/sketchpad-3d-model-mcp/commit/03a820132d7dcf20ce59736d97accd2258584cee))
* **viewer:** rebuild the browser viewer with Vite and Svelte 5 ([b20ff4d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/b20ff4dcdeefba9e4eb2644a09bad004cb5c2718))
* **viewer:** redesign the viewer as an architect's drawing ([856ca03](https://github.com/khromov/sketchpad-3d-model-mcp/commit/856ca032fdba98b993e21da76e9fb4792099e4e7))
* **viewer:** redesign the viewer as an architect's drawing ([962986c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/962986cd97de2067036db1a9e9a3cec3c197a89e))
* **viewer:** rename the table mode to Try it, and show a loading screen until the model is on the table ([2e5c26d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/2e5c26d5092602d867761bb6554f35b2b35315f7))
* voxel stress solver with contact, print layers and creep sag ([1fc961f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/1fc961f3f90288e5d275151ecdfcba37d40ee1b5))


### Bug Fixes

* accept only plain decimal numbers in view strings ([f596404](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f596404b4c1e590e0641ff364214579138a3d54b))
* check the objects shown with a model one at a time ([9dd6bdc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/9dd6bdc35e9191c8b5bb51a7b3ab086df0c3fa15))
* clip faces at the near plane instead of dropping them ([fbab1b9](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fbab1b9e2868cc392c19c8f1b4fd2d712b4d32fb))
* **deps:** cap inline payloads at 2 MiB and keep SDK-style input schemas ([35ce447](https://github.com/khromov/sketchpad-3d-model-mcp/commit/35ce4478e3e8cdc64342d115638fea03a6a836c8))
* **deps:** replace @modelcontextprotocol/sdk with tmcp ([282b8b8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/282b8b8553483db1c903396072cf92088129a8fe))
* **deps:** replace @modelcontextprotocol/sdk with tmcp, test on Bun ([d179685](https://github.com/khromov/sketchpad-3d-model-mcp/commit/d179685088baef42e2f328b343ea57c2a0e957e3))
* eight reported bugs in renders, imports, the force test and the slicer button ([8a24f47](https://github.com/khromov/sketchpad-3d-model-mcp/commit/8a24f476c9f0c5f7d32bed0294c33f82d7d90fa8))
* end the running job when the engine is disposed ([9570771](https://github.com/khromov/sketchpad-3d-model-mcp/commit/9570771f98f23817fc4fdce140b863f6df62a9af))
* find imported files however the code names them ([7254c56](https://github.com/khromov/sketchpad-3d-model-mcp/commit/7254c56dfb9b968bc8a8699c532d34d21bb30bfe))
* hint at bundled libraries when an include file is missing ([4cdc19d](https://github.com/khromov/sketchpad-3d-model-mcp/commit/4cdc19d37cccc13ddabd93a52c3b887a51e8de14))
* import only the files that a model really asks for ([fcacec8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fcacec875d5e385c98435f63c66ba1323e83ad37))
* judge fits by contact area, let object weights follow the print settings, and close viewer races ([444455b](https://github.com/khromov/sketchpad-3d-model-mcp/commit/444455b085d081743dcf9164ddfcf6259622f368))
* judge heat, resting supports and thin skins honestly, and keep the user's setup when a test is refused ([639e82a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/639e82a458e61edfd3f96056225a3ac80972a95c))
* keep a good render when OpenSCAD recovers from an error ([ebf0225](https://github.com/khromov/sketchpad-3d-model-mcp/commit/ebf022552a646d767176cfaf79c45e5bbe251e20))
* keep dark colours readable in previews ([90371cb](https://github.com/khromov/sketchpad-3d-model-mcp/commit/90371cb78973715163768d0cb65f592ea8b00125))
* keep echoed strings with newlines whole ([312ba5f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/312ba5fe0eb3ec436a375c98a36abd952f9430fd))
* keep the axis gizmo and multiview titles off the model ([a4c1d8e](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a4c1d8e273d4e88d9c5086137703fde1fbffd739))
* keep vector cameras steady near straight down ([fcd0ae1](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fcd0ae1ca7ccc55a1317f06ea1c8f7139e6247d3))
* let render_turntable look from below instead of upside down ([17d65fb](https://github.com/khromov/sketchpad-3d-model-mcp/commit/17d65fb72dea85ee705242b32b75a52bd91143f9))
* load fonts when a bundled library calls text() ([fa3344a](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fa3344ada83e0d885b0094a51f5914cb06f9ed04))
* never run a job longer than OPENSCAD_TIMEOUT ([4baffc7](https://github.com/khromov/sketchpad-3d-model-mcp/commit/4baffc75b71d55cdd31cb340959e116146e573a8))
* **physics:** stand and tip columns and thin parts at the right angle, and measure drops and pushes correctly ([678d8c2](https://github.com/khromov/sketchpad-3d-model-mcp/commit/678d8c26dc2b932e793d9190e4f44ebe745b4ae8))
* reject cameras with no direction or distance ([76904bf](https://github.com/khromov/sketchpad-3d-model-mcp/commit/76904bf2b9a793d0382c4e3576d9c7f49db01dab))
* render tweaks: dark colours, overlays and camera nits ([bb7d482](https://github.com/khromov/sketchpad-3d-model-mcp/commit/bb7d482cada261351686e52b50c988aa80493fc6))
* report invalid params as input errors ([38663fd](https://github.com/khromov/sketchpad-3d-model-mcp/commit/38663fd6b39c1e04548000dd1243a02cc887ae05))
* run table tests in a worker, keep model names, and follow the version on screen ([5afd2f9](https://github.com/khromov/sketchpad-3d-model-mcp/commit/5afd2f9f4b5c1e6abd673525a14cfd9af0f29d57))
* run tool calls one at a time, in the order they arrive ([a9ca4ef](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a9ca4eff4c11c058ec61c9ad7061ae793a6411b2))
* say that sag over months and years is extrapolated ([c6d2671](https://github.com/khromov/sketchpad-3d-model-mcp/commit/c6d2671eeef1429aca23eb43f29ad0dd1ddeeabc))
* say when the rest of a part has little margin too ([cf97418](https://github.com/khromov/sketchpad-3d-model-mcp/commit/cf974189fadc6e9141abac5018bfaa6839e3d5ed))
* slivers in an object no longer break the viewer's table ([c218cbb](https://github.com/khromov/sketchpad-3d-model-mcp/commit/c218cbbae573677f83913a2c2acb1e2f8e203327))
* stop a turntable as soon as it is too large to return ([332de40](https://github.com/khromov/sketchpad-3d-model-mcp/commit/332de4065d54002d375247d65d3613e0842db6c0))
* stop outlining the facets of smooth curves ([3c64ff8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/3c64ff8358eb305f76d75a986a3fd6f89ae378b6))
* stop the server from crashing on Node 24 ([aea0df8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/aea0df88194a54029eff1a568d928a9f86e2bd80))
* stop the server from crashing on Node 24 ([e608b8e](https://github.com/khromov/sketchpad-3d-model-mcp/commit/e608b8e53e2cc588e1a13a08c278d1aca1e6591e))
* **stress:** keep narrow gaps open, separate pieces that only touch, and do not promise strength in the warm ([f8090c4](https://github.com/khromov/sketchpad-3d-model-mcp/commit/f8090c495fc6fb0191fb697be926bb8f9ddf634a))
* **stress:** say that a part breaks when even an uncertain spot is far too weak ([c735359](https://github.com/khromov/sketchpad-3d-model-mcp/commit/c735359c514189dc480add48ee5b4c064030455b))
* use the lowest published layer bond strength for each plastic ([28511cf](https://github.com/khromov/sketchpad-3d-model-mcp/commit/28511cf01d0207c1ec2120bb0906973bb745b251))
* **viewer:** address review findings on the Svelte viewer ([c6825dc](https://github.com/khromov/sketchpad-3d-model-mcp/commit/c6825dc29c3a42fb09a3ad1988cc396a53b3fc84))
* **viewer:** bolder axis arrows and a top-right legend ([ac5d1e0](https://github.com/khromov/sketchpad-3d-model-mcp/commit/ac5d1e02b465c451e7a55030471a68b12cfb66c7))
* **viewer:** do not wait for the slicer to close on Linux, or stop it ([1f3856b](https://github.com/khromov/sketchpad-3d-model-mcp/commit/1f3856b567af68ee028bfa6638547fdf04795453))
* **viewer:** draw the bend again, keep print settings and results in step, and announce the verdict ([6ee20e0](https://github.com/khromov/sketchpad-3d-model-mcp/commit/6ee20e083dc071bc8b2d052f8924e98085c6a2d6))
* **viewer:** keep quick print setting changes on the table ([fbd61d8](https://github.com/khromov/sketchpad-3d-model-mcp/commit/fbd61d88573cf6324dc6b462e693a1eadbee4c08))
* **viewer:** keep quick print setting changes on the table ([ebd333e](https://github.com/khromov/sketchpad-3d-model-mcp/commit/ebd333e24c6f83eaee64cab4bbb9b1325c08f0bb))
* **viewer:** keep the WebSocket open when downloading in Firefox ([158879c](https://github.com/khromov/sketchpad-3d-model-mcp/commit/158879c152802058c67b4a68f18ce02fe307a94c))
* **viewer:** no hairline gap at the edge of colour swatches ([a9f3f82](https://github.com/khromov/sketchpad-3d-model-mcp/commit/a9f3f82eda9868479ef0f0f37b4dc30860edb2d3))
* **viewer:** polish the redesigned viewer ([7121b3f](https://github.com/khromov/sketchpad-3d-model-mcp/commit/7121b3fafd901f713017219e9f35e566f2a57aba))
* **viewer:** raise the model in the viewport, hints under the axis key ([b5eb052](https://github.com/khromov/sketchpad-3d-model-mcp/commit/b5eb05215a98b9c133e3416f330f7c469467c89d))
* **viewer:** slightly darker blueprint blue in dark mode ([e0ec4f4](https://github.com/khromov/sketchpad-3d-model-mcp/commit/e0ec4f40a59ed14ed4d1a9603f150f6539413fc2))
* **viewer:** switch modes in one go, with the menu complete from the first frame ([2efdad7](https://github.com/khromov/sketchpad-3d-model-mcp/commit/2efdad7149520b955172c322827adb7054081865))


### Performance Improvements

* rasterise only the part of each row a triangle covers ([2be6592](https://github.com/khromov/sketchpad-3d-model-mcp/commit/2be659229501fdb1cd5200ac3bf8cd73faca8dd5))
* store cut-cell matrices as triangles and free old preconditioners ([681bd05](https://github.com/khromov/sketchpad-3d-model-mcp/commit/681bd052273ca3f64b52f00a0a8265a745ae10c2))
* use the SIMD build of Rapier ([9b364b5](https://github.com/khromov/sketchpad-3d-model-mcp/commit/9b364b5fa82d1b94c8a487d3ac7c155e80b7db09))
* **viewer:** spend at most 8 ms per frame on the table's physics ([0f1fd76](https://github.com/khromov/sketchpad-3d-model-mcp/commit/0f1fd766ca405715c239464e1a8d58438f714cd1))


### Build System

* publish as sketchpad-3d-model-mcp via release-please and npm OIDC ([e0a1303](https://github.com/khromov/sketchpad-3d-model-mcp/commit/e0a1303b27663af2bf7f796f0596ca125e8a11b0))
