# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

[COMPATIBILITY.md](COMPATIBILITY.md) records supported protocol revisions and
configuration lifecycle status. Planned migrations have no assigned removal
release until that reference and the release notes say so.

## [Unreleased]

## [0.18.0] - 2026-12-29

This release has three breaking changes: tools refuse arguments they don't know, Clerk authentication is gone, and `get_api_key` no longer takes `reveal`. It also adds `delete_log_export`, batch `insert_log`, any config key through `config` and a few newer Portkey fields. Log reads and failed-write errors mask credentials in more places.

### Changed

- **Breaking:** tools refuse a top-level argument they don't know, instead of ignoring it. The error names the argument and nothing is sent to Portkey.
- The stdio server checks `PORTKEY_TOOL_DOMAINS` and `PORTKEY_BASE_URL` at startup and exits on a bad value. A server that used to start with a typo there, and fail on each request, now stops.
- The website's docs tables are readable on a phone and by keyboard, and Getting started has a full config and first call.

### Removed

- **Breaking:** Clerk authentication (`MCP_AUTH_MODE=clerk`) and its `CLERK_*` settings are gone, and `/auth/info` no longer returns a `clerk` object. This comes ahead of the 2027-01-31 date announced earlier. An HTTP server still set to `clerk` fails to start. Set `MCP_AUTH_MODE=bearer` and `MCP_AUTH_TOKEN` before you upgrade. See the migration notes in [COMPATIBILITY.md](COMPATIBILITY.md).
- **Breaking:** `get_api_key` no longer takes `reveal`. Portkey ignores it since backend 1.32.1, and only shows a raw key to signed-in users.
- `jose` is no longer a runtime dependency.

### Added

- `create_config` and `update_config` take `config`, which sets any top-level config key, such as `signals`, guardrails or `request_timeout`.
- `strategy_mode` accepts `single` and `conditional`.
- `delete_log_export` deletes a completed, cancelled or draft log export.
- `insert_log` takes `entries` to insert several logs in one call.
- Log exports can include `api_key_id`.
- `next_usage_reset_at` on the create and update tools for API keys, virtual keys and providers.
- `grouped_gateway_base_url` on `register_deployment` and `update_deployment`.
- `portkey-admin-mcp --help` (`-h`) and `--version` (`-v`) print and exit, without an API key or starting the server.

### Fixed

- Log and audit reads mask three more forms. In a record's query, that's JSON search text that was cut off and has a `value` member, and the value after a credential name in a flat list like `["api_key", "..."]`. In URLs, it's the user and password in a query value like `?next=//user:password@host`, percent-encoded or not.
- The error from a failed write no longer shows the password of an `http:user:pass@host` URL in a schema or tool description, or a piece of 8 or more characters from a URL value you sent that was cut at a `;`.
- `insert_log` no longer says "Successfully" when Portkey answers `success: false`.
- When a bad setting stops the stdio server, it prints a one-line message instead of a stack trace.
- The error investigation runbook no longer reads as if only the provider grouping needs Enterprise. Every analytics tool does.
- Eight deployment and analytics tool descriptions said "Enterprise-gated" twice.

## [0.17.3] - 2026-12-29

This release fixes reads that got in the way of a write. A property like `password` is readable now in a guardrail check's schema and in a config's output, tool and function schemas, so you can write these back. Schemas sent as a JSON string read as before. A failed write also keeps more of the ordinary words in its error, and several list and get tools return fields they used to drop, such as integration tags, MCP server workspaces and member emails.

Reads and error text mask credentials in more places. Configs, guardrail checks and logs now mask lists of hosts and URLs, and logs also mask query parameters given as a list and paths that start with `//`. If you copy a config or check from a read and write it back, look for `[REDACTED]` first and put the real value in.

### Added

- GitHub Releases now carry the signed build provenance for the npm tarball and the MCPB bundle as `.intoto.jsonl` files, so you can pass one to `gh attestation verify --bundle`.

### Changed

- The website marks the events of a page opened with `?utm_source=codeswhat-test`, so our own checks of the live site can be filtered out. Following a link loads a new page, so each page a check opens needs the parameter. No other campaign parameter or click ID is collected.
- The website footer now says what PostHog analytics records.
- The Docker image and the MCPB desktop extension ship newer runtime dependencies: `jose` 6.3.1, `express-rate-limit` 8.7.6, `helmet` 8.3.1, `@hono/node-server` 2.1.13, `router` 2.3.0, `qs` 6.17.2, `encodeurl` 2.0.3, `ip-address` 10.7.7 and `object-inspect` 1.14.0.

### Fixed

- These reads dropped fields that Portkey returns, and now include them:
  - `list_integrations`: tags.
  - `list_mcp_servers`: workspace ID, name and slug, auth type, gateway URL, organisation ID and owner ID. `get_mcp_server`: workspace ID.
  - `list_workspace_members`, `get_workspace_member` and the users in `get_workspace`: email, scopes, settings and workspace ID. `update_workspace_member` shows them too when Portkey sends them.
  - `list_collections` and `get_collection`: default flag and status. The list also has the child collection and prompt counts.
  - `list_mcp_server_capabilities` and `list_mcp_integration_capabilities`: total and enabled counts by type.
  - `get_prompt_version`: the raw template flag.
- A config read masked a property like `password` in vLLM's `structured_outputs.json` and Gemini's `generationConfig.responseFormat.text.schema`, so you couldn't write the config back. It's readable now, and failed writes keep those schemas' ordinary words, as for the other output schemas below.
- `get_log` withholds a `query` string that is cut-off JSON naming a credential further in, such as `[1, {"api_key": "...`. So is search text that opens the way JSON does and quotes a credential name right before `:` or `,`, such as `["timeout"] "code": 500`.
- A secret that holds a `;` could show its end in a URL field, as in `?sig=abc;def ghi=tail`. A name after `;` can't hold a space now, so the whole value is masked. A failed write that echoes the whole value removes all of it too.
- A failed write's error and log line could keep the `ab://` of a sent secret such as `ab://cd` that sat inside a URL's user and password. It's removed now.
- `get_guardrail` masked a property like `password` in a check's `schema` or `jsonSchema`, so you couldn't write the check back. The property's schema is readable now, in dry runs too. Its `default`, `const` and `examples` are still masked. So is anything there that isn't a schema keyword. A schema sent as a JSON string reads as before.
- In those schemas, a property named `auth` now has its `default`, `const` and `examples` masked, so send the real value if you write one back. An `auth` key anywhere else in them has its strings masked too, apart from `type`.
- The `changes` list in an `update_guardrail` dry run now masks and shows the same things as `current` and `would_send`. A change inside a masked object or list is listed once, at that spot.
- A failed write's error could lose ordinary words if a logged body held Gemini's `logprobsResult`, llama.cpp's `completion_probabilities`, or vLLM's `prompt_logprobs` or `stop_token_ids`.
- It could also lose them to a JSON schema in `output_format`, `output_config.format`, `generationConfig.responseSchema`, `generationConfig.responseJsonSchema`, `guided_json` or a Responses API stream event.
- Errors and log lines now also drop non-schema values under a credential-like name in guardrail and model output schemas.
- `get_config` and `list_config_versions` masked a property like `password` in a config's JSON schemas, so you couldn't write the config back. The property's schema is readable now. Its `default`, `const` and `examples` are still masked, unless one is just `true`, `false`, `null` or empty. So is anything there that isn't a schema keyword.
- That covers `response_format`, tool, function and other output schemas in `override_params` and `default_params`, and `default.jsonSchema` checks in guardrails and hooks, in nested targets too. A schema sent as a JSON string, or kept anywhere else, reads as before.
- In those config schemas, a property named `auth` now has its values masked, so send the real ones if you write it back. So are the strings under an `auth` key, apart from `type`. Under a property named `headers`, an empty list or object that isn't schema is masked too.
- An `update_config` dry run now masks and shows the same things in `changes` as in `current` and `would_send`. A change inside a masked value is listed once, at that spot. A whole added or removed header map now lists its header names, with each value masked.
- A failed config write's error and log line could lose ordinary words from those schemas. They're left in now. The values the read masks are still removed.
- In 0.17.2, a failed guardrail write, prompt write, render, completion or `insert_log` call could leave a password in the error and log line. It had to be in a schema's `custom_host` or `host` with no `https://` in front. An `?api_key=` in a `url` with no `https://`, under a schema's `headers`, was left in too. Both are removed now.
- Reads showed a list of hosts or URLs with no `https://` in full, such as `custom_host: ["user:password@host"]` or `url: ["/v1?api_key=..."]`. Each item is masked now, as a single string is, so send the real one if you write it back. A list under `host` or `custom_host` masks an email address too.
- A failed guardrail write, prompt write, render, completion or `insert_log` call now removes the credentials in those lists from schemas too.
- A failed write could repeat a query credential, such as an `?api_key=` value, from a schema value that's masked whole. That covers one under a `headers` property. It's removed now.
- `get_log` showed the user and password in a path or URL that starts with `//`, such as `//user:password@host/path`. They're masked now.
- `get_log` and `list_audit_logs` showed credentials under `hosts`, `custom_hosts` and `customHosts`. A string or list there is masked as `host` and `custom_host` are. In all of them, hosts joined by commas each lose their user and password. A bare name such as `@type` stays readable, except as a single `host` or `custom_host` string in an audit `request_body`.
- They also showed credentials in query parameters given as a list, such as `[{"name": "api_key", "value": "..."}]`, `[["api_key", "..."]]` or `["api_key=..."]`. `get_log` now masks `query_params`, `queryParams` and `query` as `list_audit_logs` masks query parameters.
- So an object under a log's `query` now has members such as `code` and `key` masked, and `headers` is masked whole. A `query` string that is search text stays readable, apart from credentials in URLs. One that is only `name=value`, such as `code=5`, is read as a parameter.
- `get_log` masked `api_key_id` and `api_key_ids` in `path`, URL fields and header values, and `list_audit_logs` in header values. They're IDs, so they're readable now.
- If an `insert_log` custom host header joined two hosts with a comma, a failed call could leave the second password in the error and log line. Both are removed now.
- Error text showed the user and password after an unusual scheme, such as `my_db://user:password@host`. It also showed the end of a password that holds an `@`, and the part after the `@` in text like `detail: password://a@b`. These are masked now, apart from a password that looks like a host name and a comma after its first `@`.

### Security

- The Docker image and the MCPB desktop extension now ship `hono` 4.13.28, which includes the fixes for GHSA-mw99-gmf7-9h45, GHSA-fp85-3h2p-83r3 and GHSA-c3fr-c59r-vjqg (an npm install resolves its own copy). The bugs are in Hono's `HEAD` handling, `validator()` and JSX renderer, which this server doesn't use.

## [0.17.2] - 2026-12-25

This release keeps credentials out of more places. When a write fails, the error and the log line no longer repeat the keys you sent, and `get_log` and `list_audit_logs` mask credentials in addresses, paths and headers. It also stops blank or null numbers from being sent as 0, which could set a rate limit or a credit limit to 0. If you set limits with 0.17.1 or earlier, check for any at 0 that you didn't mean.

Two things can look different after you upgrade. Some calls that used to go through are now refused, including blank, null or true/false values where a number is needed, a nested `defaults` on `update_workspace`, an `update_log_export` with nothing to change, an incomplete AWS credential on `create_virtual_key`, and `[REDACTED]` as a value on more writes. And some harmless words in errors and logs are masked, such as the value of a `code` parameter in a URL.

### Fixed

- Number arguments turned `null`, an empty or blank string, `false` and `[]` into 0, and `true` into 1, and sent the result. A `rate_limits` entry with `value: null` was sent as a limit of 0, and so was a null usage-limit `credit_limit`. These values are now refused before anything is sent, with a message saying a number or numeric string is expected. Numbers and numeric strings work as before, and a workspace's `is_default` still takes `true` and `false`, sent as 1 and 0. Where a field accepts null, such as `alert_threshold` on a usage-limit policy, the pricing multipliers and the hyperparameters, null is still sent as null.
- Optional paging and filter arguments that turned a null or blank value into 0 now leave it out: the analytics `_min` and `_max` filters, the log export filters, including their `page_size` and `current_page`, `response_status_code` on `list_audit_logs`, `page` on the three SCIM mapping and group lists, and `page_size` on `list_access_policies`. A blank `cost_max` used to filter for a cost of at most 0.
- `update_workspace` ignored a nested `defaults` argument and reported success. It's refused now, and the message names the flat fields to use.
- `update_integration_workspaces` sent back a stored `next_usage_reset_at` that had already passed when you changed `credit_limit`, `alert_threshold` or their `global_` forms. A passed date is now left off the limit being changed.
- `update_integration_models` refused a `pricing_config.type` of null.
- `create_prompt`, `update_prompt` and `migrate_prompt` refused `function: null` on the flat `{type: "function", name}` tool form.
- `update_virtual_key` didn't remove a `key` you sent from error text or logs. It does now.
- Some writes remove the credentials you sent from the log line of a failed request. That only happened when Portkey answered with an error. It now happens for network errors and unreadable responses too.
- `get_prompt` and `get_prompt_version` now read a tool's `output_schema` or `outputSchema` the way they read `parameters`, so a property with a credential-like name keeps its schema. The `default`, `const` and `examples` of a parameter named `auth` are now masked.
- The `secret_mappings` hint on `update_virtual_key` now says the list replaces the stored one.
- A prompt tool's `parameters` or `input_schema` could show a value held under an `auth` key, for example inside `default` or `examples`, on a read and in a failed write's error and log line. It's masked now. A parameter named `auth` keeps its schema.
- When Portkey answered a successful request with something that wasn't JSON, the error quoted the start of it. If that was a key you'd sent, part of it showed in the error and the log. The error now gives the request and HTTP status without any of the body.
- `update_log_export` with nothing to change sent an empty update and reported success. It's refused now.
- `create_virtual_key` refused `aws_auth_type: "serviceRole"` on its own, and AWS, Vertex service account or Azure Entra credentials passed only through `secret_mappings`. It now sends them, and Portkey checks the rest.
- `create_virtual_key` accepted an incomplete AWS credential, such as an access key ID with no secret. It now refuses it before sending anything and names what's missing. A blank value counts as missing for AWS auth. If an `aws_auth_type` in the wrong case gets refused, the error gives the right spelling.
- A harmless header value, such as a user agent, could blank part of an ordinary word in a failed write's error. When a header doesn't carry a credential and the end of its value is one word of fewer than 16 letters, that word is now removed only where it stands alone.
- A credential in the query of an unencoded URL nested inside another URL's query wasn't masked. It is now.
- `https://a.com,ops@a.com`, a link followed by a Markdown mailto link and `ssh://git@host` lost their host or user when masked. They hold no secret, so reads show them unchanged now. Error text still masks them. A `host` or `custom_host` field still masks them, and so is `ssh://git:password@host`.
- When a failed write's error text was withheld because there was too much to scrub, either a text that's too large or a request that's too costly to search it for, the HTTP status went with it. It's kept now.
- A prompt tool's schema showed `[REDACTED]` for references under `discriminator.mapping` keys such as `auth`, and refused them on write. A local `#/` pointer or a `.json`, `.yaml` or `.yml` schema path is readable and writable now. Other strings under those keys are still masked.
- Error text from Portkey could show a credential written after a harmless name, such as `https://a.com/x?api_key=...`, `detail: token=...` or a quoted message. It's masked now. Some harmless words that follow a name like `key:`, or `code=` in a URL, are masked too.
- `get_log` masked the user and password in a URL but not credential query values, in URL fields and header values. It masks both now, also in a header value with no scheme, such as `/v1?api_key=...`. So does `list_audit_logs` for header values.
- `list_audit_logs` returned `uri` and `query_params` as they came. It masks credential query values and the user and password of a URL in both now, and in a `path` or `href` in `request_body`. That includes one that starts with `//user:password@host`.
- `get_log` didn't mask `path` and `href` fields, or strings listed under keys such as `urls`. It masks the user, password and credential query values there now, and in `host` and `custom_host` fields. An `x-portkey-custom-host` header with no scheme, such as `user:password@host`, is now masked too, in `get_log` and `list_audit_logs`.
- A credential in a percent-encoded URL nested inside another, such as `next=https%3A%2F%2F...%3Fapi_key%3D...`, is now masked on reads and in error text. It's read one level deep. Harmless ones, such as `ssh%3A%2F%2Fgit%40github.com` or a `mailto:` body with a link and then an address, are left as they are.
- A failed write's error could keep the last word of a key you sent if a header's value ended in the same word, or if `%20` came right before it. It could also keep the end of a secret you sent that holds a character such as `&`, `;` or a space, when Portkey repeated it after a name like `client_secret=`. All of these are removed now.
- A failed write's error could keep a secret you sent in its `code`, `slug` or `type`. They're scrubbed like the message now.
- Error text that already had `[REDACTED]` after a credential name came back with an extra `]`. It doesn't now.
- A long run of text such as `a.a.a.` in an error from Portkey could hold the server up for seconds while it looked for a URL. It takes milliseconds now.
- A failed integration, secret reference, guardrail or MCP integration write could repeat a credential you'd sent, in the error and the log. It's removed now.
- The same goes for `insert_log`, `render_prompt`, `run_prompt_completion`, `create_api_key`, `invite_user`, feedback and log export metadata, and a prompt's `parameters` and `template_metadata`. For `insert_log`, that includes the user and password in an `x-portkey-custom-host` header.
- Deployment and organisation settings writes did the same. They remove your credentials from both now.
- `update_jwt_auth_settings`, `update_organisation_settings`, `register_deployment` and `update_deployment` sent `[REDACTED]` as a real value. They refuse it now.
- So do `create_prompt`, `update_prompt` and `migrate_prompt` for `parameters` and `template_metadata`, and `create_api_key`, `invite_user`, feedback and log export writes for their metadata.
- `create_virtual_key` sent an empty or blank `key` for `bedrock` and `sagemaker` when it was the only credential. That's refused now. Other providers can still send one.
- A failed `create_virtual_key` with a Vertex service account blanked the whole account in the error, project ID and client email included. Only its credentials are removed now.
- `create_virtual_key` now trims `aws_auth_type`. Its missing-credential error also says Vertex and Azure Entra credentials can come through `secret_mappings`.

## [0.17.1] - 2026-12-24

This release fixes update tools that deleted settings you didn't mention, and create tools that ignored fields and still reported success. It covers configs, workspaces, guardrails, API keys, virtual keys, providers, integrations and prompts. If you changed any of these with 0.17.0 or earlier, check them, starting with config targets, workspace default guardrails, and spending and rate limits.

Three things can look different after you upgrade. Some calls that used to drop a field now refuse it and say what to use instead. Some updates read the current record first, so the Portkey key needs read permission as well as update. And some reads return more: `get_config` shows the whole config, `get_prompt` and `get_prompt_version` show full tool and function definitions, and credentials inside URLs are masked in more places.

### Fixed

- `update_config` kept only `provider` and `virtual_key` on each target you passed in `targets`. Portkey replaces the whole config on update, so `weight`, `custom_host`, `api_key`, `override_params` and every other field stored on those targets were deleted. `create_config` ignored the same fields. Both now send every target field as given, including nested targets and fields this server doesn't list. If you updated targets with 0.17.0 or earlier, check them against `list_config_versions`.
- `get_config` showed only some settings, so a read, edit and write back could lose the rest without any sign. It now returns the whole config, with credentials and URL passwords masked as `[REDACTED]`. Supply those values again when you send targets back.
- A target no longer needs `provider` or `virtual_key`. Only an empty target, or one whose values are all null, is refused, and Portkey validates the rest.
- Null values and string status codes stored on a target can be sent back as `get_config` shows them.
- The refusal to write `[REDACTED]` back now says that leaving a field out inside `targets`, or inside a guardrail's `checks` or `actions`, removes it.
- When `create_config`, `update_config`, `create_workspace`, `update_workspace` or `update_api_key` fails, the credentials that were sent are removed from the error text and the log line, including header values and credentials inside URLs.
- `update_workspace` sent only the default settings you passed. Portkey replaces the whole `defaults` object on update, so changing `metadata` or `is_default` removed the workspace's default input and output guardrails and its default user API key config, and changing one guardrail list removed the other settings. This affects 0.1.0 through 0.17.0. It now reads the workspace, applies what you passed and writes the rest back, and writes nothing if the read fails. If you changed workspace defaults with 0.17.0 or earlier, check the workspace's default guardrails.
- `get_workspace`, `list_workspaces` and the `create_workspace` result showed only `is_default` and `metadata` under `defaults`. They now show every default, with credential-like values masked as `[REDACTED]`, and `create_workspace` and `update_workspace` refuse to write that marker back.
- `create_guardrail` and `update_guardrail` dropped `on_success.feedback`, `on_fail.feedback` and `sequential` from `actions`, so feedback in the shape Portkey documents was sent as an empty object. All three are sent now, as are other fields inside `actions`, `on_success`, `on_fail` and `feedback`.
- `create_guardrail` and `update_guardrail` also dropped any field they didn't list on an entry in `checks`. The list is sent whole, so an update removed those fields. They're sent now.
- A null feedback `value` or `weight` was sent as 0. It's now sent as null, and `metadata` accepts a string, an object or null, so stored feedback can be written back. `on_success`, `on_fail` and `feedback` accept null too.
- `replace_guardrail_mcp_servers` and `upsert_guardrail_mcp_server` dropped `capability_ids`, the name reads use, so writing back what you read widened a mapping from the chosen tools to every tool on the server. Both now accept it for `mcp_integration_capability_ids`, refuse the two names when they differ, and refuse unknown keys. A null list counts as left out. If you wrote mappings back with 0.17.0 or earlier, check them with `list_guardrail_mcp_servers`.
- `update_api_key` sent only the `default_*` values you passed, so the key's other defaults could be lost. It now reads the key, applies what you passed and sends the result, and writes nothing if the read fails. It refuses `[REDACTED]` in `default_metadata`.
- `get_api_key` and `list_api_keys` showed the `allow_config_override` stored under `defaults`, which can read `false` on a key with nothing set. They now show the key's top-level value there, and `update_api_key` writes that value back.
- `update_integration_models` dropped `cache_read_input_token` and `cache_write_input_token` prices, `pricing_adjustments` on a model, and any field under a model, `configurations`, `pricing_config` or `pay_as_you_go` that it didn't list, so writing back a model you had read could lose them. This affects 0.7.0 through 0.17.0. All are sent now, apart from extra keys inside a single price. Stored nulls and pricing types other than `static` are accepted, and an entry from `list_integration_models` can be sent back as is, apart from masked values, which need the real ones: `name` is sent as `model_name` and `id`, `created_at` and `last_updated_at` are left out. `list_integration_models` now shows `is_custom` and `is_finetune` as booleans when Portkey returns them as numbers or strings, so they can be written back. If you updated models that had custom pricing, check their prices.
- `list_integration_models` didn't show a model's `pricing_adjustments`. It does now.
- `update_integration_workspaces` dropped the `usage_limits` and `rate_limits` arrays that reads return, so writing them back could lose the limits. This affects 0.2.0 through 0.17.0. Both arrays are sent now, as are `global_usage_limits` and `global_rate_limits` for global access. A workspace can be named with `workspace_id` as well as `id`, and a field the tool doesn't know is refused by name.
- `update_integration_workspaces` sent `credit_limit` and `alert_threshold` as a monthly cost limit and `rate_limit_rpm` as the only rate limit, so changing one value could turn a weekly token budget into a monthly cost limit or remove other limits. This affects 0.2.0 through 0.17.0, and the `global_` fields from 0.7.0. It now reads the stored limit, changes only what you passed, and sends the other stored limits back with it. It writes nothing if a read fails or if it's unclear which stored limit or workspace you meant. The integration's list can name a workspace by slug, so a UUID or other id that isn't in it is looked up, which needs permission to read workspaces. If you set limits with these fields, check them with `list_integration_workspaces` and `get_integration`.
- `get_integration` didn't show `tags`, and `update_integration` replaces the whole map, so setting one tag could lose the others. This affects 0.13.0 through 0.17.0.
- `create_integration` and `update_integration` silently dropped unknown keys in `pricing_adjustments`, such as a misspelled multiplier. They're refused now. This affects 0.7.0 through 0.17.0.
- `create_prompt`, `update_prompt` and `migrate_prompt` dropped `function.strict`, `cache_control` and any other key they didn't list in `tools` and `functions`, so a strict tool lost strict mode. All of them are sent now, and `type` accepts tool types other than `function`. `migrate_prompt` also reported a change, and wrote a new version, on every run against a stored tool that had such a key, or when you passed an empty `tools` or `functions` list and none was stored. A null function `description` or `parameters` and the flat `{type: "function", name, parameters}` form are accepted too.
- `get_prompt` and `get_prompt_version` showed only tool and function names or flags. They now return the full definitions. Stored credentials in them are masked as `[REDACTED]`, including strings under `auth`, and prompt writes refuse that marker in `tools` and `functions`, so a masked definition has to be sent with the real value. Parameter schemas stay readable, `enum` lists included, with one limit: a `default`, `const` or example under a credential-like or `headers` parameter is still masked, as is a credential query parameter in any URL, even a placeholder in a description. When `create_prompt`, `update_prompt`, `migrate_prompt` or `promote_prompt` fails, credentials in `tools` and `functions` are removed from the error text and the log line. `get_prompt_version` also no longer fails on a tool with no `function`.
- `run_prompt_completion` and `render_prompt` dropped hyperparameters they didn't list, including `response_format`, `seed` and `max_completion_tokens`, and refused a string `stop`. Both now send them. `variables`, `metadata` and `stream` inside `hyperparameters` are refused. A null `temperature`, `top_p`, `presence_penalty` or `frequency_penalty` was sent as 0. A null hyperparameter is now sent as null. Custom billing metadata keys were dropped too. String values are now sent, other values are refused, and `validate_completion_metadata` follows the same rule.
- `create_api_key`, `create_virtual_key`, `create_provider` and `create_workspace` ignored nested `usage_limits`, `rate_limits` or `defaults` where the tool takes flat fields, and reported success, so a key or provider could be created with no budget. `update_api_key`, `update_virtual_key` and `update_provider` ignored nested `usage_limits` the same way, so a budget change could be lost. `update_api_key` also ignored nested `defaults`, and `update_virtual_key` ignored `deploymentConfig` and the camelCase Azure, AWS, Vertex, Workers AI and Oracle fields. They all refuse those names now and say which fields to use. Check anything you created or changed that way with 0.17.0 or earlier.
- `create_virtual_key` dropped the AWS, Vertex AI and Workers AI fields, so the key was created without its credentials. It now takes them in snake case (`aws_access_key_id`, `vertex_service_account_json`, `workers_ai_account_id` and so on), refuses the camelCase spellings, including the Azure `resourceName`, `deploymentName`, `apiVersion` and `deploymentConfig`, and no longer requires `key` when an AWS access key ID, AWS role ARN or Vertex service account is given. The credentials are removed from error text and logs, and `get_virtual_key` and `list_virtual_keys` mask `awsExternalId`. The Azure Entra and Oracle fields were dropped the same way. They're refused now, with a pointer to the `configurations` object on `create_integration`, which is passed through as given.
- `rate_limit_rpm` on `update_virtual_key` and `update_api_key`, and `rate_limit_value` on `update_provider`, replaced every stored rate limit, token limits included. They now read the current limits and change only the value of the request limit with the same unit, and write nothing if the read fails. All three accept a `rate_limits` array to replace the whole list (`update_virtual_key` and `update_provider` didn't before), and refuse it together with the flat field. `update_api_key` used to ignore the flat field then.
- A usage limit change on `update_api_key`, `update_virtual_key` or `update_provider` left out the stored `next_usage_reset_at`, so Portkey could work out a new reset date. A future date is now kept while the reset cadence stays the same.
- `get_workspace`, `list_workspaces` and the `create_workspace` result showed a stored `defaults.is_default` that could differ from the workspace's top-level `is_default`. They now show the top-level value there.

### Changed

- Rewrote the descriptions of the usage-limit list and create tools, both SCIM mapping tool sets and the two guardrail MCP-server write tools, so it's clearer which one to call. The rewording itself doesn't change behaviour.
- Masked output shows a null or empty credential as it is stored, not as `[REDACTED]`. This applies to every tool that masks credentials. Inside header maps such as `custom_headers`, every value still reads as `[REDACTED]`, null and empty ones included.
- Masking now also covers `extra_headers`, the `user:password@` part of any URL, and the values of credential query parameters such as `api-key`, `sig`, `code`, `token` and `key`, whether `&` or `;` separates them. This covers configs, integration configurations, guardrails, secret references, virtual key `model_config`, audit log request bodies, and the URL fields of MCP integrations and MCP servers. A URL masked this way is refused if you send it back unchanged.

## [0.17.0] - 2026-12-24

This release adds a low-context discover mode, per-caller Portkey keys for HTTP, a `.mcpb` desktop extension and three runbook prompts. Oversized list results now come back as a truncated page instead of an error, and credential masking covers more places. Clerk auth mode still works in 0.17.0, but it's deprecated and will be removed in 0.18.0, no earlier than 2027-01-31, so move to `MCP_AUTH_MODE=bearer`.

### Added

- `PORTKEY_TOOL_MODE=discover` lists three tools (`search_tools`, `describe_tool` and `call_tool`) in place of the full catalog, for clients with small context windows. The default is `full`. All writes go through `call_tool`, so auto-approving it approves them all unless you set `PORTKEY_READ_ONLY=true`.
- Per-caller Portkey keys in HTTP mode: with `PORTKEY_CALLER_KEYS=true`, a request can send its own key in `x-portkey-api-key`, so Portkey's RBAC and audit trail apply per person. A request without the header still runs on `PORTKEY_API_KEY` if it's set. Only `PORTKEY_CALLER_KEYS=required` isolates callers.
- A `.mcpb` desktop extension on each GitHub Release, for one-click install in Claude Desktop and other MCPB hosts.
- Three runbook prompts: `rotate_api_key_runbook`, `audit_workspace_runbook` and `investigate_errors_runbook`. Each one is listed only when the tools it requires are enabled.

### Changed

- A list result over `PORTKEY_MAX_TOOL_RESULT_BYTES` now returns as many items as fit, plus a note on how to get the rest. Other oversized results, and a list whose first item alone is too big, still return an error.
- Clerk auth mode (`MCP_AUTH_MODE=clerk`) and its `CLERK_*` settings are still deprecated and work in 0.17.0. 0.16.18's warning said removal was coming in 0.17.0; that has moved to 0.18.0, no earlier than 2027-01-31. Only `MCP_AUTH_MODE=clerk` triggers the startup warning, not the `CLERK_*` settings. The replacement is `MCP_AUTH_MODE=bearer` with `MCP_AUTH_TOKEN`.
- Startup now logs a warning when your tool domains and read-only mode together leave no tools registered.
- Credential masking on wide objects is about 1.5x to 2x faster.

### Fixed

- Upstream errors sent as `{"error": "..."}` or `{"detail": "..."}` now show that text instead of `HTTP error! status: N`.
- An empty or blank `PORTKEY_BASE_URL` now falls back to the default Portkey URL instead of failing at startup.
- Leading or trailing whitespace in `PORTKEY_API_KEY`, such as a newline from a secrets file, is now trimmed.

### Security

- Your `PORTKEY_API_KEY` is now masked in tool results, error messages and request-failure logs if an upstream response echoes it, including percent-encoded spellings. 0.16.18 passed an echoed key through as is, so check older logs if you share them. Result masking applies to keys of 16 characters or more.
- Credentials echoed in upstream error text are masked, and validation errors are scrubbed and cut to a bounded length. A config that isn't a valid JSON object now fails with a fixed message that doesn't quote it.
- Masking covers more cases: passwords in URLs, truncated or malformed headers and inline configs, credential fields in `list_audit_logs` request bodies, and the provider `key` on integration, provider and virtual key writes.
- Passwords in URLs, such as a guardrail webhook URL or an MCP integration URL, now read back as `https://[REDACTED]@host`. An update that still carries the masked URL is refused, so put the real password back first. MCP integration, virtual key and organisation SSO writes now have the same check for `[REDACTED]` values.
- Very large or deeply nested input is now bounded. Redaction stops at 64 levels, and writes that are checked for `[REDACTED]` are refused past that depth. A long dry-run `changes` list is cut with a `changes_truncated` note. `migrate_prompt` and `promote_prompt` stop with an error, before writing anything, if a name search matches more than 5,000 prompts and the exact name isn't in the first 5,000.
- The Docker image and `.mcpb` bundle now ship `hono` 4.13.27, which includes the fix for GHSA-fchq-xxfc-3c5m (an npm install resolves its own copy). The bug is in Hono's AWS Lambda adapters, which this server doesn't use.

For the full detail, see [0.17.0-rc.1](https://github.com/CodesWhat/portkey-admin-mcp/blob/v0.17.0/CHANGELOG.md#0170-rc1) and [0.17.0-rc.2](https://github.com/CodesWhat/portkey-admin-mcp/blob/v0.17.0/CHANGELOG.md#0170-rc2). rc.1 removed Clerk auth and rc.2 restored it.

## [0.17.0-rc.2]

### Changed

- Clerk auth mode (`MCP_AUTH_MODE=clerk`) and its `CLERK_*` settings, removed in 0.17.0-rc.1, are back. The mode is still deprecated and logs a warning at startup. Its removal moves to 0.18.0, no earlier than 2027-01-31.

### Security

- Update the locked `hono` from 4.13.19 to 4.13.27, which includes the fix for GHSA-fchq-xxfc-3c5m. The bug is in Hono's AWS Lambda adapters, which this server doesn't use.
- Failed-request log lines and error text now mask the operator's `PORTKEY_API_KEY` when the request runs on a caller key.

## [0.17.0-rc.1]

### Removed

- Remove Clerk JWT authentication and its `CLERK_*` settings. HTTP deployments
  using `MCP_AUTH_MODE=clerk` must switch to `MCP_AUTH_MODE=bearer`, configure
  `MCP_AUTH_TOKEN`, and update their clients before upgrading. Startup fails
  with migration guidance when the retired mode is selected.

### Added

- Three more Jazzer.js fuzz targets, taking the set to 31. `template-format` checks the new `detectTemplateFormat` (the messages-array check `get_prompt` runs on a template) against its own statement of the rule over raw text, JSON pieces and non-string values, and that `[null]`, `[1]` and invalid JSON come back as a plain string instead of throwing. `config-value` checks `parseConfigValue` over raw text, configs with a planted secret that are cut off or have trailing text, and non-string values, and that a thrown message is one of two fixed strings with no 8-character window of the input. `egress-domain` checks `EgressAllowlistDomainSchema.safeParse` against a hand-written statement of its contract (1 to 255 code units, an IP literal or labels of 1 to 63 letters, digits and inner hyphens, one leading `*.` and one trailing `.` allowed) and that it never throws.
- A Jazzer.js fuzz target for the usage and rate limit builders in `src/lib/limits.ts`, taking the set to 28. `limits` feeds `mergeUsageLimitsUpdate` caller updates and API-shaped existing limits (null cadences, non-enum `periodic_reset` strings, `next_usage_reset_at`, undefined members) and checks each field against a per-field statement of the contract: supplied fields win, the rest carry over, `next_usage_reset_at` is never carried, a supplied cadence replaces the other one, the existing limits are read once and only when something is supplied, and neither input is mutated. It also checks the create and update builders (defaults only on create, 0 kept), `assertResetCadenceExclusive` and the rate limit wrappers.
- A Jazzer.js fuzz target for the input schemas and the validation error guard, taking the set to 27. The tool-input target skips schema validation and never reaches the guard, so `schemas` drives them directly. It checks the `current_page` and `page_size` schemas accept exactly the unset values, safe integers in range and ASCII digit strings (padded with JavaScript white space) whose value is `Number(input)`, `PathIdSchema` refuses exactly the empty string and the six spellings of a dot segment and keeps an accepted id to one path segment once encoded, `ToolChoiceSchema` and `toPromptToolChoice` round-trip, and `guardValidationErrors` shows at most 20 issues plus `+N more`, scrubs the key before clipping to 2000 characters plus `...`, and passes every other error through.
- Two more Jazzer.js fuzz targets for the SR6 redaction paths, taking the set to 26. `error-text` plants a random secret after a credential name (`api_key`, `password`, `x-api-key`, `Authorization` with an optional Basic, Bearer or Digest scheme) as `name=value`, `name: value`, a JSON pair or URL userinfo inside random text, and checks `redactErrorText` never lets it survive, never grows the text past the marker length per match, and leaves text with no `=`, `:` or `@` alone. `audit-body` builds request bodies by hand, with repeated member names, unicode-escaped names, deep nesting and cut-off tails, and checks `redactAuditRequestBody` (and the duplicate-member check behind it) against planted secrets and a plain `JSON.parse` of the input.
- Optional per-caller Portkey keys in HTTP mode. Set `PORTKEY_CALLER_KEYS=true` (`true`, `false`, `1`, `0` or `required`, in any case; anything else stops startup) and a request can send its own key in `x-portkey-api-key`, so Portkey's RBAC and audit trail apply per person. Each such request gets a Portkey service built for that key alone, never cached or shared. A request without the header falls back to `PORTKEY_API_KEY`, and with neither gets a 401 JSON-RPC error. `required` closes that fallback: a request without the header gets the same 401 even when `PORTKEY_API_KEY` is set, and startup logs `callerKeys` as `"required"`. A malformed key (not 16 to 512 printable ASCII characters, or the internal sentinel) gets a 400 that doesn't echo it. `PORTKEY_API_KEY` is optional at startup in this mode, stdio ignores the flag, and with it off the header is ignored. The key is masked in upstream error text, logs and tool results (payload values and property names only, before the response-size check, so the MCP envelope stays intact and the cap holds). Its percent-encoded form is masked too, as are string values in a result's `_meta` and in non-text content blocks such as embedded resource text, though not base64 `data` or `blob` fields. Server auth still applies. Use TLS, since the key travels in a header. See the README's "Per-caller Portkey keys (HTTP)".
- Three runbook MCP prompts for common admin flows: `rotate_api_key_runbook` (confirm the key, check usage, rotate, verify, then update consumers before `key_transition_expires_at`), `audit_workspace_runbook` (read-only audit of members, keys, limits, configs, guardrails and audit logs, ending in a findings report) and `investigate_errors_runbook` (error rate, status codes and stacks, then localise by provider and model). Each prompt validates its arguments, names only tools that exist, and tells the agent to stay within the configured tool domains. Each runbook declares required and optional tools. It is registered when every required tool is registered, so `PORTKEY_READ_ONLY=true` hides the rotation runbook and a `PORTKEY_TOOL_DOMAINS` subset hides each runbook whose required tools fall outside it. When an optional tool is missing, its step is left out of the prompt, the remaining steps are renumbered, and the text never names a tool the server doesn't register, so `PORTKEY_TOOL_DOMAINS=analytics` still lists `investigate_errors_runbook`. `time_range` rejects control, line and paragraph separator, and invisible format characters (including bidi overrides), not just CR and LF. It also accepts only a relative duration (`last 6 hours`, `past 2 weeks`, `last day`, `24h`, `today`, `yesterday`, `this week`) or ISO 8601 dates and date-times, alone or as a pair joined by `/`, `..`, `to` or `-`, so instruction-like text never reaches the rendered prompt. An optional argument sent as an empty string, as some clients do for a blank field, counts as absent. In discover mode the runbooks tell the model to call each named tool through `call_tool`.
- `PORTKEY_TOOL_MODE=discover` is an opt-in low-context mode for clients with small context windows. The server lists three tools, `search_tools`, `describe_tool` and `call_tool`, about 2 KB of `tools/list` instead of about 500 KB for all 226. The tools behind `call_tool` are the ones full mode would register after `PORTKEY_TOOL_DOMAINS`, `?tools=`, `PORTKEY_TOOLS`, `PORTKEY_TOOLS_EXCLUDE` and `PORTKEY_READ_ONLY`, so a filtered-out tool can't be searched, described or called and gets the usual unknown-tool error. `call_tool` runs the same wrapped handler through the same validation, so results, errors and size caps match a direct call, and `describe_tool` returns the same input schema `tools/list` shows in full mode. `call_tool` is annotated destructive, or read-only when `PORTKEY_READ_ONLY` is on. `full` is the default and leaves `tools/list` unchanged; the value is case-insensitive and anything else stops startup with an error, in stdio and HTTP. Startup logs the mode and how many tools sit behind `call_tool`, and the generator and tool-quality scripts strip the variable. `call_tool` projects results like a direct call, and a disabled tool is left out of search and refused with the same `Tool X disabled` message, as an error result.
- GitHub Releases now carry a `.mcpb` desktop extension (`portkey-admin-mcp-<version>.mcpb`) for one-click install in Claude Desktop and other MCPB hosts. The host asks for the Portkey API key at install and keeps it in the OS secret store. `npm run build:mcpb` builds the bundle locally, `npm run validate:mcpb` checks `mcpb/manifest.json` (CI runs it), and the release workflow attests the bundle with build provenance like the npm tarball.

### Changed

- Startup now logs one warning when `PORTKEY_TOOL_DOMAINS` and `PORTKEY_READ_ONLY` together (plus `PORTKEY_TOOL_MODE=discover`) leave no tools registered, for example `tracing` with read-only on. The warning names the active selection and says the server exposes no tools, in stdio and HTTP, once per process. Lists in `PORTKEY_TOOLS` and `PORTKEY_TOOLS_EXCLUDE` that leave nothing still stop startup with an error.
- A list result over `PORTKEY_MAX_TOOL_RESULT_BYTES` now returns a truncated page instead of an error. The result is a list when its payload is a top-level array or an object with exactly one array field (any name on a `list_*` tool, `data`, `items` or `results` elsewhere). The server keeps the largest prefix of items that fits, leaves every other field as it was so the output schema still matches, and adds a second text block (also set as `_meta["portkey/truncated"]`) with `truncated`, `returned`, `available`, the upstream `total` when there is one, `reason` and `continuation`. For tools with `page_size` and `current_page` (zero-based), `continuation` is the `{ page_size, current_page }` whose call starts at the next unseen item, using the largest page size the tool allows that lands exactly on it (a page bigger than the one that was cut is fine, since it is cut again with a fresh hint), plus a `note` to narrow the filters when the offset only divides into pages under 5; for the rest it says to narrow the filters. A call with `current_page` above 0 and no `page_size` also gets the narrow-the-filters sentence, with a note that the page size isn't known, because the upstream default page size differs by endpoint and the first item's offset can't be worked out from it. `list_configs` gets that sentence, because Portkey ignores paging for configs. Results that aren't lists, and lists whose first item alone is over the cap, still return the error. A warning is logged with the tool name and the two counts. There is no opt-out.
- With `PORTKEY_CALLER_KEYS=true` and `PORTKEY_API_KEY` set, HTTP startup now logs one warning that a request without `x-portkey-api-key` runs on the operator key, and that `required` stops that. `required` is the only mode that isolates callers, and the README says so. The README's low-context section also notes that discover mode sends every write through the single `call_tool`, so a client that auto-approves by tool name approves them all; use `PORTKEY_READ_ONLY=true` with auto-approve.
- `npm run build:mcpb` now builds a reproducible bundle: two builds of one commit give the same SHA-256. Staged files carry the commit time (or `SOURCE_DATE_EPOCH` when set), and the pack step runs with a pinned clock, sorted file order and `TZ=UTC`, because `mcpb pack` stamps entries with the build time and adds them in directory order.
- Result redaction is about 8x faster on a large list. It works out each key's escaped and percent-encoded spellings once per result instead of once per string and property name, and a string that holds none of them is returned without being split. A 5,000-item, 1.5 MB list result went from about 32 ms to about 4 ms. Output is unchanged.
- Building a server is about 60% faster. The `page_size` maximum that the truncation hint reads was converted to JSON Schema again on every construction, and every HTTP request builds a server. Each schema is now converted once and the answer kept. The median `createMcpServer` call went from about 0.75 ms to about 0.30 ms.
- Cutting an oversized list result to fit `PORTKEY_MAX_TOOL_RESULT_BYTES` is about 2x faster at 1 MB and about 3x faster at 8 MB. The search for the largest fitting prefix used to serialise the whole candidate result for every probe, about 26 passes over a 1 MB list. It now sizes each item once and adds up the prefixes, then checks the chosen prefix against a real measurement. The same items are kept and the output is unchanged.
- The Docker builder stage and the CI, coverage, mutation, fuzz and website workflows now install with `npm ci --ignore-scripts`, as the release workflow already did. The only install scripts in the tree belong to esbuild, fsevents and lefthook, and none is needed: esbuild's binary ships through `optionalDependencies`, fsevents is an optional macOS watcher, and lefthook only installs local git hooks. A compromised dependency can no longer run code at install time on a runner or in the image build.
- Credential-key masking is about 1.5x to 2x faster on wide objects. A property name is now normalized once instead of up to four times, and split into words only when it holds "token". A 71,000-member audit request body went from about 73 ms to about 37 ms, a dense `name: value` error text of 1 MB from about 71 ms to about 33 ms, and a 30,000-change redacted diff from about 83 ms to about 38 ms. A request body that is already the redacted text skips two extra serialise-and-compare passes. Output is unchanged.

### Fixed

- An upstream error sent as a plain string, such as `{"error": "Invalid workspace"}`, or as a FastAPI-style `{"detail": "..."}`, now becomes the error message instead of the generic `HTTP error! status: N`. The order is `message`, then a non-empty string `error`, then a string `detail`. A string `error` is read with the top-level fields, so a top-level `message` still wins over it. An empty string `error` and a non-string, non-object `error` behave as before. The message still has the API key masked.
- An empty or whitespace-only `PORTKEY_BASE_URL` now falls back to the default Portkey URL instead of failing at startup. MCPB hosts pass an empty string when the optional base URL field is left blank.
- `PORTKEY_CALLER_KEYS` no longer goes quiet when the HTTP server starts without `MCP_TRANSPORT=http`. `npm run start:http`, the `portkey-admin-mcp-http` bin and the Vercel handler don't set it, so the flag was read as stdio and dropped, and with `PORTKEY_CALLER_KEYS=required` every request, even one with no header, ran on `PORTKEY_API_KEY`. The HTTP app now always resolves the flag as HTTP. Setting the flag under the stdio server now logs a warning (it used to be a debug line) saying it only applies to the HTTP server.
- Result scrubbing now masks property names next to `ok` and `data` too. A tool that passes an upstream body through as is, with `ok` and `data` at the top, used to keep every other top-level property name as it came, so a key echoed as a name leaked. Only `ok`, `data` and `error` (and `message` and `details` inside `error`) keep their names now. Other names are masked the same way names are anywhere else in a result, and two names that mask to the same text still stay apart.
- The key is now masked in more spellings. The "HTTP request failed" log line and the upstream error text used to remove only the raw key, so a 401 body that echoed a key containing characters like `+`, `/` or `=` in percent-encoded form (`%2B`) put it in the log. They now go through the same masking as tool results, which also covers the JSON-escaped form. Tool results and errors also mask the percent-encoded form with lowercase hex (`%2b`), which some proxies produce.
- A tool result with `isError` set can no longer come back as a success, and an error result can no longer have an empty message. A callback that returned `structuredContent` of `{ ok: true, ... }` next to `isError: true` was passed through as ok, and an empty text block, a JSON body with `"message": ""` or an error envelope with an empty message all produced `error.message: ""`. The error now wins over an envelope that contradicts it, and an empty message becomes `Tool execution failed`. The new `tool-result` fuzz target found both.

### Security

- A config Portkey returns as text that isn't valid JSON no longer puts that text in the error. `get_config` and `list_config_versions` used to let `JSON.parse` throw its own `SyntaxError`, and newer V8 messages quote a slice of the input, which can be provider credentials. They now throw `Portkey returned a config that is not valid JSON` with no input text and no `cause`. A config that parses to something other than an object (`null`, an array, a number, a string or a boolean) used to be cast to a config and passed on. It now throws `Portkey returned a config that is not a JSON object`. An empty string is still `{}`.
- Upstream error text and validation errors are scrubbed and bounded. A credential an upstream echoes in an error body, such as `api_key=...` in a 422 `detail`, is masked in the tool error and the log line (`name=value`, `name: value`, `"name":"value"`, bearer values and URL `user:password@`). Input and output validation errors now go through the same key scrubber as results, and a large invalid output reports the first 20 issues plus a count instead of one error per field per row, with the whole message clipped to 2000 characters, in full and discover mode.
- Two unbounded loops now stop at a budget. The `changes` list in an `update_guardrail` or `update_config` dry run stops at 5000 changes or about 256 KB of paths and values, whichever comes first, and a cut diff adds `changes_truncated` saying how many changes it shows. The exact-name prompt lookup behind `migrate_prompt` and `promote_prompt` reads at most 50 pages of 100, and fails with a clear error, before any write, when a page repeats or the pages run out of budget with no match.
- Header masking closes four edge cases. `get_log` masks a `request_headers` or `response_headers` string that isn't valid JSON (a map Portkey truncated, say) whole as `[REDACTED]`, the same rule `list_audit_logs` already applied, instead of returning it as is. Redaction stops at 64 levels, so a log or inline config nested thousands deep no longer crashes it with a stack overflow, and anything below that depth comes back as `[REDACTED]` rather than unscrubbed. The `user:pass@` part of a `custom_host` or `customHost` URL, nested `targets` included, and of any URL-shaped header value is masked as `[REDACTED]@`; a URL without userinfo is untouched. Userinfo is also masked in URLs embedded anywhere in a header value (`Link: <https://u:p@h/x>; rel="next"`) and in `base_url`, `webhook_url`, `url` and `endpoint` fields (any URL-named field: `*_url`, `*_uri`, `*_endpoint`), and an object under a non-credential header is now walked to the same depth cap instead of returned as is. In HTTP mode with `PORTKEY_CALLER_KEYS=true`, the MCP transport and adapter error logs scrub the caller's key from the error message.
- Tool results now scrub the key the request actually runs on, not only a caller's. In stdio, in HTTP without caller keys, and in `PORTKEY_CALLER_KEYS=true` mode when a request sends no header, the operator's `PORTKEY_API_KEY` is masked in result payloads the same way a caller key is. The 16-character minimum still applies to the operator key, so a short test key is left alone.
- Result scrubbing stops at 64 levels, like header masking. A `structuredContent` nested thousands deep used to overflow the stack and come back as an error result. It now scrubs, and anything below the cap comes back as `[REDACTED]`.
- `npm audit` is back to 0 at every severity. The `@anthropic-ai/mcpb` packaging tool (a dev dependency, never shipped) pulled in `tmp` (arbitrary file write through a symlinked `dir`, and path traversal through the prefix or postfix) and a nested `zod` (memory exhaustion on oversized constrained collections). `overrides` now pin `tmp` to 0.2.7 and mcpb's `zod` to 4.6.7, the same version the server uses. The production tree was already clean.
- Hostile input can no longer make redaction, search or diagnostics do far more work than the input is worth. Scrubbing a result with thousands of property names that scrub to the same text numbers the collisions in linear time, where it took about 30 s for 20,000 names. Splitting a 100 KB upper-case config property name is linear too, down from about 7 s. `search_tools` rejects a query over 500 characters and scores each distinct word once, with a repeated word still counting as often as it was written. The "Refusing to send `[REDACTED]`" error names at most 20 paths of 200 characters each and counts the rest, so many markers under one long property name no longer build a message of tens of megabytes. An `x-portkey-config` header value that is an array stops at the 64-level depth cap instead of overflowing the stack, and the unknown-tool error in discover mode scrubs and clips the name it repeats to 100 characters.
- A `PORTKEY_API_KEY` with leading or trailing whitespace (a stray space or newline from a secrets file) is now trimmed once, wherever it is read. fetch strips that whitespace from the `x-portkey-api-key` header, so upstream saw and echoed the bare key while the scrubbers held the padded string, and an echo of the key in a result or an error wasn't masked. Sending and scrubbing now use the same trimmed key, the 16-character minimum for scrubbing applies after the trim, and a whitespace-only value counts as unset.
- The `changes` list in a dry run (`update_guardrail`, `update_config`) now masks the `user:pass@` part of a replaced URL on both sides. A changed `url`, `webhook_url` or `custom_host` string was masked in `current` but showed its old value in `before` and its new one in `after`, because the field name was lost before the value was scrubbed. The diff now scrubs each value under the key it sits at, the same way `current` does.
- Log reads now mask an inline `x-portkey-config` header value that opens with `{` or `[` but isn't valid JSON, such as a truncated config that still holds a provider `api_key`. It comes back as `[REDACTED]` whole instead of unmasked. A config id or slug such as `pc-abc123` is left as it is.
- Closed the last low SR4 leftovers. Request logs and the oversize-response error now scrub the key from the request path and cap it at 512 characters, since migrate_prompt builds a path from an ID the upstream chose. A key echoed with mixed-case percent escapes (`%2B` next to `%2f`) is masked, where only all-uppercase and all-lowercase escapes were before. A malformed inline `x-portkey-config` is masked when zero-width characters sit before its opening brace. The token-word check on key names reads each word once instead of rescanning earlier words, which took over a second on a 25,000-word key. A write payload nested more than 64 levels deep is refused with a clear error instead of overflowing the stack while it is checked for `[REDACTED]` markers.
- The private-host guard now also judges a `PORTKEY_BASE_URL` host with two or more trailing dots by its canonical IPv4 form, so `127.1..`, `0x7f.1..` and `2130706433..` are blocked like their single-dot forms. These hosts don't resolve (dns.lookup and fetch give ENOTFOUND), so this is hardening, not a reachable bypass.
- URL userinfo is now masked when the scheme is followed by extra slashes or backslashes, such as `https:///user:pass@host`, `https:////user:pass@host` or `http:\\user:pass@host`. The URL parser skips any run of `/` and `\` after an http, https, ws, wss or ftp scheme, so those spellings carry a username and password that the mask used to miss in dry-run diffs, `current`, `get_guardrail` and every other masked result. The size search behind list truncation also stops building its per-item tables once a prefix is over the result cap, so a response of millions of tiny items near the 8 MiB upstream limit no longer allocates tens of MiB to be cut down.
- SR6 redaction fixes. On the HTTP transport with caller keys, results and diagnostics now scrub the operator's `PORTKEY_API_KEY` as well as the caller's key, so an upstream record that holds the operator key can't reach a caller. The form-encoded spelling of a key (`~` as `%7E`, a space as `+`) is scrubbed too, and `list_prompt_versions` and `list_partial_versions` scrub the whole template before cutting the 200-character preview, so a key at the cut leaves no fragment. URL userinfo is masked when the password holds an apostrophe, and in a `custom_host` such as `https:///user:pass@host`. It is also masked in `get_log` URL fields (`request.url` and the like) and in the `url` fields of the MCP integration and server tools. An `x-portkey-config` header joined by a comma to an inline config (`pc-demo, {"api_key":"..."}`) is masked whole. A header or config string with a repeated JSON member is no longer returned as is, since the first credential survived the last-wins parse. `list_audit_logs` masks credential-named fields in `request_body`, and the provider `key` on integration, provider and virtual key writes.

- The `CI` and `Coverage` workflows now key their concurrency group on the pull request number instead of the head branch name. `github.head_ref` has no fork owner in it, so a fork PR from a branch named like a maintainer's (`dev/0.16`, say) shared its group and cancelled the maintainer's run. The release workflow's `attest-release-assets` job, which signs the release attestations, now runs in the protected `release` environment like the other publishing jobs.

### Tests

- The `tool-lists` fuzz target passes generated settings directly to the tool name filter. This avoids native memory growth from repeatedly replacing values in the process environment on Linux.

- CI builds the `.mcpb` a second time, from a fresh stage, and fails if its sha256 differs from the first build.
- CI smoke-tests the unpacked `.mcpb` (starts it, lists tools, checks no dev or test files ship) and fails on any production npm audit finding.
- Four more Jazzer.js fuzz targets, each in the weekly `Fuzz` workflow: `caller-key` (the `x-portkey-api-key` check), `redact-values` (exact-value scrubbing of tool results, raw and percent-encoded, with binary `data` and `blob` fields left alone), `time-range` (the runbook `time_range` grammar) and `path-segment` (the dot-segment guard against the URL parser).
- The `Fuzz` workflow takes a `targets` dispatch input (comma-separated, empty for all) so a long run can fuzz a subset. A plan job builds the matrix from `fuzz/*.ts` and rejects a name that isn't a target; the weekly schedule still covers every target.
- The weekly `Mutation` run now also mutates `src/lib/redact-values.ts`, `src/lib/caller-key.ts`, `src/lib/base-url.ts` and `src/tools/discover.ts`, with the job timeout raised from 90 to 150 minutes. A new `mutate` dispatch input (comma-separated `src/` paths, checked before use, empty for the configured list) scores just some files.
- The weekly `Mutation` run also mutates `src/lib/mcp-server.ts` and `src/tools/index.ts`, and now runs as three shard jobs (`core`, `server`, `tools`, two at a time) so each stays under the 150-minute timeout. The 85% break threshold applies per shard, and each shard uploads `mutation-report-<shard>`. `normalizeToolResult` and `measureToolResultBytes` are exported for tests only, so the result envelope can be checked with empty, missing, non-text and non-JSON content.
- Property tests (fast-check, fixed seed) for the paged list previews: the list shapes `findListPayload` accepts and rejects, `takeListItems` cutting only the list without touching the input, `nextPageFor` across the safe-integer range, the largest-prefix-that-fits rule and notice fields through a registered tool, and a walk that follows the continuation hints from any starting page with no gap or repeat.
- The weekly `Mutation` run gains a fourth shard, `services`, over the 24 `src/services/*.service.ts` files other than `base.service.ts` (about 14 minutes). A scoped run over them left 72 survivors, and 71 are now killed by service tests: list calls with no params, each filter's query name, null JSON bodies on config create and update and invite resend, the `{ success: true }` returns, and the request bodies handed to the partial and prompt updates. The remaining one, an `inFlight` guard in `health.service.ts` that can never be false, is recorded as equivalent in `tests/services.test.ts`.
- Two more Jazzer.js fuzz targets in the weekly `Fuzz` workflow, the first async ones. `bounded-read` feeds `readBoundedText` and `readBoundedJson` a stream of random chunks (invalid UTF-8, multibyte characters split across chunks, empty chunks) against a limit at, under and over the body size, and checks the text matches a one-shot decode, an oversized body rejects with the right limit and cancels the stream, and JSON fails only with `SyntaxError` or `ResponseBodyTooLargeError`. `tool-input-errors` calls every registered tool handler, with fetch stubbed, using fuzzed arguments (the tool's own field names, wrong types, deep nesting, long strings, the API key in three spellings) and checks it never throws, always returns an envelope under the size cap (an error one carries a message), and never contains the key. `scripts/fuzz.mjs` runs a target that exports `async function fuzz` without `--sync`, since Jazzer.js doesn't await the promise with it.
- Three more Jazzer.js fuzz targets in the weekly `Fuzz` workflow. `error-response` feeds `parseErrorResponse` error-shaped JSON (message, error, errors, detail and nested envelopes with wrong-typed fields), non-JSON text, invalid UTF-8, deep and oversized bodies, streams that fail part way and bodies already read, under any content-type, and checks the result against a separate model of the documented rules. It also sends the same bodies through a real service request and checks the API key is gone from the `FetchError` in every spelling. `tool-result` feeds `normalizeToolResult` content blocks, texts and `structuredContent` of every shape, and checks the output is one text block holding an envelope with a boolean `ok`, that `isError` means `ok: false` and an error always has a message, that `structuredContent` matches the text, and that normalising twice changes nothing. `tool-lists` feeds `parseToolAllowlist` and `parseToolExcludelist` real tool names, case variants, near misses, names split by a space or newline, empty entries and duplicates, and checks the parsers against a reference, that an unknown name stops startup with the documented error, that every catalog name passes, and that registration follows the lists.
- Two more Jazzer.js fuzz targets for the redaction paths added in #388 to #390, and wider coverage in two existing ones. `key-words` checks `isRedactedKey` against a reference written from scratch that scans a key one character at a time, over token, max and min, setting and credential words, odd separators and long upper-case runs (the acronym split), and also checks keys built to the documented rule. `marker-walk` builds write payloads thousands of levels deep, wide enough to pass the 20-path cap, cyclic, with quoted keys and near-miss markers, and checks `findRedactedMarkers` against an iterative reference walk, that the only error is the clear 64-level one (never a RangeError), and that the `assertNoRedactedMarkers` message names the right paths and stays under a fixed length. `redact-values` now plants the percent-encoded key with lower-case and mixed-case hex escapes, and `header-redaction` feeds `x-portkey-config` malformed inline values behind whitespace and zero-width prefixes, which must be masked whole, next to slugs and look-alikes that must pass unchanged.

## [0.16.18] - 2026-12-14

Read tools no longer hand credentials to the model: guardrail checks, config versions, virtual key model configs, integration model headers, and log and audit headers are now masked, and write tools reject the masked marker so a read-then-write can't overwrite a stored secret. This release also adds read-only mode, per-tool allow and deny lists, `get_log` `include_bodies`, and `dry_run` for config and guardrail updates, plus coverage-guided fuzzing.

### Added

- `PORTKEY_READ_ONLY=true` registers only the tools whose `readOnlyHint` annotation is `true` (112 of 226), in both stdio and HTTP. Write tools never appear in `tools/list`, and calling one returns the normal unknown-tool error. A tool whose annotations omit `readOnlyHint` or fail validation keeps the hint inferred from its name (`get_`, `list_`, `validate_`, `render_` and `download_` infer `true`, everything else `false`), and the filter runs after `PORTKEY_TOOL_DOMAINS` and `?tools=`, so they intersect. `true`, `false`, `1` and `0` are accepted in any case; unset or empty is off, and any other value stops startup with an error. The server instructions say it's in read-only mode, and startup logs how many tools are registered. The LobeHub manifest generator and the tool-quality check strip the variable so a stray export can't truncate their output.
- `PORTKEY_TOOLS` (allowlist) and `PORTKEY_TOOLS_EXCLUDE` (denylist) take comma-separated exact tool names, in both stdio and HTTP. Spaces and empty entries are ignored, and unset or empty means the list is off. They combine with `PORTKEY_TOOL_DOMAINS`, `?tools=` and `PORTKEY_READ_ONLY` as an intersection: exclude wins over the allowlist, and read-only wins over both, so the allowlist can't re-add a write tool. Names are checked against the full catalog at startup: an unknown name stops startup with an error that lists it, and so does a combination that leaves no tools. A name outside the enabled domains, or a write tool under read-only mode, is just not registered. When a list is set the server instructions say only a subset of tools is enabled, and startup logs how many tools registered and which filters are on. The generator and tool-quality scripts strip both variables.
- `get_log` takes an optional `include_bodies` boolean. It defaults to `true`, so existing calls return the same payload. Set it to `false` and the request and response bodies, plus the debug `finalUntransformedRequest`, `originalResponse` and `transformedRequest` bodies, come back as `{ omitted: true, bytes }`, where `bytes` is the UTF-8 length of the JSON body that was left out. Headers, metrics and every other field stay intact. Portkey's `GET /logs/{logId}` has no field selection, so the trim happens after the fetch and before the result size check, which lets a log with a multi-megabyte body fit under `PORTKEY_MAX_TOOL_RESULT_BYTES`. The oversized-result error for `get_log` now suggests `include_bodies: false`.
- `update_config` and `update_guardrail` take `dry_run`. With it set, the tool reads the current resource, builds the exact request body the real call would send, and returns `dry_run: true`, `would_send`, `current` and a `changes` list of structural diff entries (`path`, `op` of `add`, `remove` or `replace`, plus `before` and `after`), without sending a PUT. `update_config` diffs the parsed config even when Portkey returns it as a JSON string, and credential-like values are masked as `[REDACTED]` in the output. A change to a credential still gets a `changes` entry, with both values masked.

### Security

- `get_guardrail` returned every check's `parameters` as Portkey sent them, so a webhook check's `headers` values and any `api_key` came back in the clear. `list_config_versions` returned each version's config the same way, with target `api_key`, `custom_headers` and `override_params` credentials, `get_virtual_key` and `list_virtual_keys` did the same for `model_config`, and `list_integration_models` for each model's `custom_headers`. All five now mask credential-named keys and every value under `headers` or `custom_headers` as `[REDACTED]`, as `get_integration` and `get_secret_reference` already did. Other fields are unchanged.
- Sending a masked value back would have overwritten the stored credential with the literal `[REDACTED]`. `update_guardrail`, `create_guardrail`, `update_config`, `create_config`, `update_integration`, `create_integration`, `update_integration_models`, `update_secret_reference` and `create_secret_reference` now reject any payload that carries that exact string, naming each path (for example `checks[0].parameters.headers.Authorization`) before any request is made. `dry_run` rejects it too. A marker under any key of a config target is caught, and only `provider` and `virtual_key` are sent for each target.
- `get_log` returned request and response headers as Portkey stored them, and `list_audit_logs` returned `request_headers` the same way, so an `Authorization`, `Cookie`, `x-api-key` or `x-portkey-api-key` value could come back in the clear. Both tools now mask the value of any credential-named header as `[REDACTED]`, matched without regard to case, in every `headers`, `portkeyHeaders`, `request_headers` and `response_headers` value of a log and inside the audit `request_headers`. A name counts as a credential when it holds `secret`, `password`, `cookie`, `authorization`, `auth`, `bearer`, `token`, `signature`, `session`, `apikey`, `accesskey`, `subscriptionkey`, `virtualkey`, `pwd`, `pass`, `csrf`, `xsrf`, `sas` or `dpop`, or when it ends in `key`, which covers `Ocp-Apim-Subscription-Key`, `x-auth-key`, `x-functions-key` and `x-ms-*-key`. Identifier headers such as `Idempotency-Key` and `x-cache-key` stay readable, and any other `*-key` header is masked on purpose. An inline JSON `x-portkey-config` has its `api_key`, `custom_headers` and other credential values masked inside it, while a config id such as `pc-abc123` is left alone. The headers can be a map, a JSON string, an array of `[name, value]` pairs, or an array of `{ name, value }` or `{ key, value }` objects (the keys can be capitalised, as in `{ Name, Value }`), and every one of those shapes is masked. Other headers, header-name spelling and every body are unchanged, and `include_bodies` behaves as before. A `request_headers` string that isn't valid JSON, such as a truncated one, can't be searched, so it's now masked whole as `[REDACTED]`, unless it's empty. A value in any other shape is returned as is.

### Tests

- The weekly `Mutation` workflow now fails below an 85% mutation score. The first full Stryker run scored 88.82% over the core modules.
- Coverage-guided fuzzing with Jazzer.js (`@jazzer.js/core`, pinned to 4.0.0) on the request-path classifiers, the Host and Origin allow-list, the private-host guard, credential redaction, the log and audit header redaction, `buildQueryString` and `diffJson`. Each target in `fuzz/` checks its invariants against the oracles the property tests use and has a seed corpus and dictionary. `npm run fuzz -- <target>` runs one, `npm run fuzz:smoke` runs all seven for 10 seconds each, and the weekly `Fuzz` workflow runs each for 10 minutes and uploads any crash input. Not part of per-PR CI.

## [0.16.17] - 2026-12-14

GitHub Releases now carry the npm tarball and an SBOM, both with build attestations. This release also fixes an empty error message, an empty-template prompt promotion, a dotted `custom.headers` redaction gap and a `LOG_LEVEL` value that silenced logging, and adds property-based and mutation testing.

### Security

- Each GitHub Release now carries the npm tarball and a CycloneDX SBOM of its production dependencies, both with GitHub artifact attestations (build provenance for the tarball, an SBOM attestation naming the tarball as subject). Verify with `gh attestation verify portkey-admin-mcp-<version>.tgz --repo CodesWhat/portkey-admin-mcp`. The npm publish and its `--provenance` are unchanged and don't wait on the new job.

### Fixed

- Pagination arguments (`current_page`, `page_size`) now reject booleans, empty or blank strings, arrays, and hex or exponent strings such as `"0x10"` and `"1e2"`, which `z.coerce` used to turn into numbers silently. JSON numbers and plain digit strings (surrounding whitespace trimmed) still work, and `null` still means "not set".
- `buildQueryString` sent the literal strings `undefined` and `null` for an `undefined` or `null` item inside an array value. Those items are now dropped, the same as a top-level `undefined` or `null`.
- `promote_prompt` created a new target prompt with an empty template when the source version's string was empty. It now rejects an incomplete source the same way it does when the target already exists.
- An upstream error body with an empty `message` string produced a blank error. `parseErrorResponse` now falls back to the HTTP status text, as it does for a missing message.
- `redactCredentials` left a `custom.headers` object unmasked, because the `custom_headers` check didn't strip dots the way the credential-key check does. Both now share one key normaliser.
- `LOG_LEVEL=constructor` or `__proto__` silenced every log line, because the level check matched inherited object keys. Only the four real levels are accepted now, and anything else falls back to `info`.

### Tests

- Property tests (fast-check, fixed seed) for the request path classifiers, `isAllowedHost`, `validateOrigin`, `parseErrorResponse` and `redactCredentials`, checked against WHATWG URL, `net.BlockList`, a reference pattern and metamorphic relations. They caught the empty-message bug above.
- Property tests (fast-check, fixed seed) for `buildQueryString`, checked against `URLSearchParams`, and for the `current_page` and `page_size` schemas, checked against a reference for which inputs are page numbers. They caught the `null` array item bug above.
- Stryker mutation testing over the auth, security, HTTP app, credential redaction, limits and request path modules plus the base service. A weekly `Mutation` workflow (also manual dispatch) publishes the score and an HTML/JSON report. It doesn't run on pull requests and has no failing threshold yet.
- Hand guard-mutation suites for the limits, organisation, config and user tools, the prompts service, and the limits, config, fetch, credential redaction, health and logger modules.
- Stryker now counts the HTTP server suite, which spawns the server as a child process, by collecting that child's coverage during the dry run.

## [0.16.16] - 2026-12-13

Rate-limit settings now reject integers too large to represent exactly. More generated and mutation tests.

### Fixed

- `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_REFILL` and `RATE_LIMIT_MAX_BUCKETS` accepted digit strings past `Number.MAX_SAFE_INTEGER` and used the rounded value. They now fall back to the default with a warning, like any other invalid value, and match the strict parser `PORT` and the session settings already used.

### Tests

- Seeded corpus tests for the Clerk claim decoder and bearer header parsing, the usage-limit merge, the in-memory rate limiter (checked against an independent token-bucket model) and the integer env parsers.
- Hand guard-mutation suites for the tool registry, prompts, base service, API key and integration tools.

## [0.16.15] - 2026-12-12

Closes gaps in how credentials are masked in tool output.

### Fixed

- `get_integration` and `get_secret_reference` mask provider credentials before they reach the MCP transcript, but each used its own key list and missed some shapes. Credentials inside arrays of objects came through, as did camelCase or kebab-case keys like `apiKey`, `privateKey` or `x-api-key`, token keys like `access_token` on integrations, and `custom_headers` sent as a string or a list. Both tools now share one matcher that ignores case and separators, recurses into arrays, and masks every value under `custom_headers`. Settings such as `max_tokens` and `token_limit` stay visible, and so does `secret_reference_id`.

### Tests

- A seeded corpus test for credential masking that runs 3000 generated configs through both tools.

## [0.16.14] - 2026-12-12

Tightens the private-host guard on `PORTKEY_BASE_URL`.

### Fixed

- The base URL guard now rejects a few loopback and private forms it used to let through. WHATWG URL keeps trailing dots, so `https://localhost.` and `https://a.localhost.` passed the localhost check. On the IPv6 side, `[::127.0.0.1]` (IPv4-compatible), `[64:ff9b::7f00:1]` (NAT64) and `[fec0::1]` (deprecated site-local) were treated as public. Trailing dots are now stripped before the name check, fec0::/10 is blocked, and the IPv4 embedded in ::/96, 64:ff9b::/96 and ::ffff:0:0/96 goes through the existing IPv4 check. `PORTKEY_ALLOW_PRIVATE_BASE_URL` still opts out for self-hosted gateways.

### Tests

- A seeded private-host corpus checked against a `node:net` BlockList oracle, plus hand guard-mutation suites for the security and auth middleware.

## [0.16.13] - 2026-12-12

Two fixes found by the new generated-input and hand-mutation test passes.

### Fixed

- Upstream error bodies with wrong-typed fields no longer pass through as-is. A body like `{"message": 42}` or `{"status_code": "500"}` used to produce a non-string message or a string status. Now a field is kept only if it's a string, `status_code` only if it's a finite number (otherwise the HTTP status is used), and a non-object `error` or `data` envelope is treated as empty. Well-formed bodies behave the same.
- With `MCP_HOST` set to an IPv6 literal such as `[::1]`, the HTTP server advertised `http://localhost:<port>` as its base URL instead of the configured address. IPv6 hosts are now bracketed when the advertised URL is built.

### Tests

- Seeded corpus tests for upstream error bodies and URL path segments, and hand guard-mutation suites for the HTTP app.

## [0.16.12] - 2026-12-12

Hardens the DNS-rebinding guard used when `MCP_AUTH_MODE=none`, and publishes more input rules in tool schemas.

### Fixed

- HTTP Host validation now only accepts a plain host and optional port (1 to 65535). Before, a Host like `localhost:80@evil.test` passed the allow-list check even though its authority points at `evil.test`, and malformed ports such as `localhost:abc` or `localhost:` also got through. Found by a new seeded Host and Origin differential test.
- Update tools that need at least one field now publish `minProperties` in their input schema, so clients validating against tools/list or the manifest reject an empty update the same way the server does.
- `update_access_policy` and `update_egress_allowlist_entry` now advertise an open output record instead of an empty object, matching the upstream body they return.

## [0.16.11] - 2026-12-11

Catches up with Portkey's OpenAPI at 46af672f. Adds 31 organisation admin tools in a new `organisation` domain (226 tools across 23 domains) and IP allowlists plus `reveal` on API keys. MCP clients should refresh `tools/list`.

### Added

- API keys: `allowed_ips` (IP/CIDR allowlist, `null` clears it) on create, update and get, and `reveal` on `get_api_key`, which asks Portkey for the raw key. Portkey only reveals to signed-in users, so API-key callers still get the masked value (Portkey spec 46af672f).
- Organisation settings and enforcement tools (10): org settings plus data-plane, log-export, metadata-schema and user-API-key enforcement policies, in a new `organisation` tool domain (Portkey spec 46af672f).
- Organisation security settings tools (6): data-plane security (`blockInlineConfig`), KMS encryption settings and role permissions with partial updates and workspace overrides (Portkey spec 46af672f).
- Organisation auth settings tools (4): sign-in, SSO and JWT verification settings (Portkey spec 46af672f).
- Organisation login domain tools (5): list, add, update, delete and verify email domains (Portkey spec 46af672f).
- Organisation SCIM tools (6): SCIM settings and SCIM group mappings with update support. The `/scim/workspaces` tool descriptions now say how they differ (Portkey spec 46af672f).
- `update_encryption_settings` is listed as Enterprise-gated, matching the spec, which says KMS encryption is available on Enterprise plans.

## [0.16.10] - 2026-11-27

Deprecates Clerk auth mode. It still works but logs a warning at startup, and it'll be removed in 0.17.0, no earlier than 2027-01-31. Switch to `MCP_AUTH_MODE=bearer`.

### Deprecated

- Clerk auth mode (`MCP_AUTH_MODE=clerk`) is deprecated and logs a warning at startup. It will be removed in 0.17.0, no earlier than 2027-01-31. Use `MCP_AUTH_MODE=bearer` instead.

## [0.16.9] - 2026-11-27

Key and provider reads now show when a usage limit resets next, and the integration `configurations` description covers SageMaker.

### Added

- Key and provider reads now return `next_usage_reset_at` alongside `periodic_reset_days`, so you can see when a usage limit resets next.

### Fixed

- The `configurations` description on `create_integration` and `update_integration` now lists SageMaker (the Bedrock `aws_*` fields plus `amzn_sagemaker_*`), and tests cover it plus the request body that reaches the API.

## [0.16.8] - 2026-11-27

Adds key and provider usage-limit reset options and a `configurations` passthrough for integrations, so provider settings the flat inputs missed reach the API. `update_config` now merges `strategy` instead of dropping fields you didn't set.

### Fixed

- `update_config` now merges `strategy` field by field like cache and retry. Setting `strategy_mode` alone used to drop other strategy fields such as `on_status_codes` and `conditions`. Targets are still replaced whole.
- `create_integration` and `update_integration` now take a `configurations` object, so provider fields the flat inputs never covered (Bedrock `aws_auth_type`, Azure `azure_auth_mode` and `azure_resource_name`, Workers AI, Cortex, OpenAI and Anthropic auth, custom headers) reach the API. The flat fields still work and override matching keys.

### Added

- `create_virtual_key`, `update_virtual_key`, `create_api_key` and `update_api_key` now take `usage_limit_type`, `periodic_reset` and `periodic_reset_days`, and the provider tools take `periodic_reset_days`, so a key or provider can use a token budget or a custom reset cadence. `periodic_reset` and `periodic_reset_days` are mutually exclusive, and updates still merge onto the limits already on the resource. Key and provider reads now return `periodic_reset_days`.

## [0.16.7] - 2026-11-26

Fixes `update_config` wiping settings it wasn't asked to change, config writes that errored after succeeding, and MCP sub-resource paging. Adds `ping_deployment` and every log-export filter, and keeps response fields several tools were dropping.

### Added

- `create_log_export` and `update_log_export` now take every filter the Portkey spec allows on a log export (token ranges, status code, metadata, trace ID, config, virtual keys, prompt slug, paging and more), and only send the ones you set. `update_log_export` also accepts `time_of_generation_min`. `total_units_min` and `total_units_max` now require whole numbers, matching the API spec.
- `ping_deployment` runs the live two-way connectivity check on a registered Gateway deployment (`GET /deployments/{id}/ping`) and returns the overall, outbound and inbound results. The catalog is now 195 tools across 22 domains.

### Changed

- `get_log` now types the log object from the Portkey spec (`request`, `response`, `metrics`, the debug request and response snapshots and the rest) while still passing every field through, including ones the spec doesn't list. Tests pin the full field set.
- README and COMPATIBILITY now say how stdio picks the protocol era: a first message carrying the `2026-07-28` `_meta` envelope gets the new revision, while a bare `initialize` (or `server/discover` without the envelope) is served as a legacy connection. A raw stdio test pins it.

### Fixed

- `get_config` now accepts a `config` that comes back as an object or null instead of a JSON string, rather than failing to parse it.
- `create_config` and `update_config` no longer throw after a successful write. The parsing accepts both the spec's `data` envelope and a bare response, and returns a note if Portkey leaves out the id or version_id. `update_config` also stopped wiping settings it wasn't asked to change: Portkey's PUT replaces the whole config, so it now reads the current config and merges your changes in (cache and retry field by field, strategy and targets replaced whole) before writing.
- `list_mcp_server_user_access`, `list_mcp_server_capabilities` and `list_mcp_integration_capabilities` now page correctly. They were sending `current_page` where the API wants a 1-based `page`, so every page after the first repeated page one. `current_page` stays zero-based and is mapped for you, `page_size` goes up to 500, and `list_mcp_integration_capabilities` takes `current_page` and `page_size` and returns `has_more`.
- `resend_user_invite` now returns the `invite_link` Portkey sends back, same as `invite_user`, and `get_user_invite` and `list_user_invites` include `accepted_at` and `invited_by` when the API provides them. Reads still never return the invite link.
- `list_all_users` and `get_user` now return each user's `workspace_ids`, which the API sends but the tools were dropping.
- `get_integration` now types the provider configuration fields the spec defines (OAuth and workload identity fields, Anthropic and OpenAI service account and federation IDs, Azure deployment config and Foundry URL, and more), and masks credential-like values such as `oauth_client_secret`, `azure_entra_client_secret` and `custom_headers` values as `[REDACTED]` instead of passing them through.
- `list_mcp_servers` and `get_mcp_server` now return `mcp_integration_slug`, `mcp_integration_url` and `mcp_integration_details` (configuration key names only, never values), and `list_mcp_integrations` returns `workspaces_count`. The capability types also cover `input_schema`, `output_schema`, `uri_template`, `mime_type` and `integration_enabled`, which already came through untouched.
- Prompt tools no longer drop response fields. `get_prompt` and `get_prompt_version` return `prompt_version_label_id`, `run_prompt_completion` returns `system_fingerprint` plus `completion_tokens_details` and `prompt_tokens_details` in `usage`, and `render_prompt` passes every rendered parameter (`thinking`, `response_format`, `max_completion_tokens`, `seed` and the rest) through in `hyperparameters`.
- The response types for the error status-code and feedback AI-model graphs, the metadata group breakdown and `get_model_pricing` now name `unique_error_codes`, `avg_weighted_feedback`, `metadata_value`, `requests_with_feedback`, and the pricing `operands`, `pay_per_hour` and `pay_per_token` fields. The tools already passed them through, and tests now pin that.
- Request deadline tests no longer race a real server against wall-clock margins, so they stay stable when the machine is loaded.

## [0.16.6] - 2026-11-23

Fixes `promote_prompt` when it creates a new target prompt and refreshes runtime dependencies.

### Changed

- Runtime dependency patches in the lockfile: `express-rate-limit` 8.7.5 and `jose` 6.2.18. The website moves to fumadocs-core 16.19.5, fumadocs-mdx 15.6.4, next 16.4.6 and posthog-js 1.453.0.

### Fixed

- `promote_prompt` carries `ai_model_id` and `finetune_id` when it creates a new target prompt, and fails before creating anything when the source version has no model selection.

## [0.16.5] - 2026-11-18

### Added

- The website measures traffic with cookieless PostHog through `e.codeswhat.com`: pageviews, pageleaves, Core Web Vitals and a short fixed list of link and copy-button clicks. It sets no cookies, builds no person profiles, collects no campaign parameters, and keeps only the referring hostname, never the full referrer or any query string. It only runs on `portkey.codeswhat.com`, and the site's CSP allows that one origin for scripts and connections.
- `create_mcp_server` accepts `workspace_id` (required with an organisation admin key) and `create_mcp_integration` accepts `organisation_id`, matching the Portkey API.
- `update_mcp_server_user_access` accepts `default_user_access` (`allow` or `deny`); `users` is now optional as long as one of the two is given. `update_mcp_integration_workspaces` accepts an empty `workspaces` list plus `global_workspace_access` and `override_existing_workspace_access`.
- `list_mcp_servers` accepts `id` and `search`, the two capability list tools accept a `type` filter, and `list_mcp_server_user_access` accepts `search`.

### Changed

- Responses from Portkey are read with a size cap, and tool results have one too. A Portkey response body over 8 MiB fails the call with an explicit error instead of being buffered whole, and a tool result over 4 MiB (text block and `structuredContent` counted separately, after JSON escaping) is replaced by a short error that says how to narrow the request. Nothing is ever truncated. Both limits are configurable with `PORTKEY_MAX_UPSTREAM_BODY_BYTES` and `PORTKEY_MAX_TOOL_RESULT_BYTES`, and a malformed value stops the server at startup. Because both copies count, the default result cap in practice allows about 2 MiB of JSON payload; raise `PORTKEY_MAX_TOOL_RESULT_BYTES` if a large list call that worked before now errors.
- `update_*` and `archive_*` tools now report `destructiveHint: true` unless a tool sets its own, since they overwrite or retire existing state and MCP treats `false` as additive-only. This includes `update_config`, `update_organisation_defaults` and the MCP integration capability and workspace updates, which had overridden it to `false`.
- The Docker image builds on Node 26.13 (26.13.1), pinned to the current multi-arch digest.
- `tools/list` is cheaper. The server converts each tool's input and output schema to JSON Schema once per process instead of on every request, which cuts the CPU for a full catalog listing by roughly two thirds.
- The generic output schema descriptions that every tool repeats in `tools/list` are shorter, which trims the catalog by about 25 KB (518,112 to 493,280 bytes). Validation is unchanged.
- The README no longer says `tools/list` is paginated. The server returns all 194 tools in one response (about 500 KB of JSON). The VS Code section notes the 128-tool cap per chat request and points to `PORTKEY_TOOL_DOMAINS`. ENDPOINTS.md says the deployment ping route isn't exposed instead of calling it deprecated, since the spec doesn't deprecate it. The distribution notes say Smithery shut down its API, CLI, SDKs and accounts on 2026-10-31 and is directory-only now.

### Fixed

- Updating a key's or provider's alert threshold or credit limit no longer drops a custom reset cadence. `periodic_reset_days` is now carried over and sent without `periodic_reset`, and an explicit `periodic_reset` replaces inherited days. `get_secret_reference` no longer fails on a status other than `ACTIVE`.
- An empty `PORTKEY_BASE_URL` no longer slips through once a default client has been created. The shared client cache treated an empty value as unset and returned the cached default client. It now fails with an invalid base URL error, like a fresh client does.
- The HTTP server now validates `PORTKEY_TOOL_DOMAINS` at startup and exits on an unknown domain. It used to start, report `/ready` healthy and then answer every `/mcp` request with a 500.
- `rotate_api_key` returned an output-validation error after the rotation had already run upstream, which dropped the one-time new key. This happened when Portkey sent `key_transition_expires_at` with an offset such as `+00:00`, or left it out. The schema now accepts both. `list_secret_references` and `get_secret_reference` accept offset timestamps too, and the list no longer fails on a status other than `ACTIVE`.
- Virtual key, API key and provider results include `usage_limits.type`, so a tokens budget no longer looks like a cost one.
- `run_prompt_completion` returns the model's `tool_calls` and legacy `function_call` instead of `response: null` after a billable call that ended in a tool request. They come back as data and the server never runs them.
- `get_workspace` and `list_workspaces` now return `is_default`, `usage_limits` and `rate_limits`. Portkey sends the default flag at the top level with `defaults` set to null, so the flag was always missing, and the limits accepted on create and update were never shown back.
- `get_token_analytics`, `get_users_analytics` and `get_cache_hit_rate` read fields that Portkey's spec doesn't return and dropped the ones it does. Token results now carry `total` and `avg` (the graph has no prompt/completion split), user results carry the unique-user `total`, and cache hit-rate results carry `simple_hits`, `semantic_hits`, `rate` and both cumulative savings fields per bucket, with `summary.total_hits` and `summary.hit_rate`.
- `update_virtual_key`, `update_api_key` and `update_provider` no longer overwrite an existing budget. Changing only the alert threshold used to send `type: cost` and a monthly reset, which turned a weekly token budget into a monthly cost one. These updates now read the current limits first and change only the fields you pass, and an update that touches no limit field sends no `usage_limits` and does no extra read. The read-modify-write isn't atomic and Portkey has no conditional writes, so concurrent limit updates to the same resource can overwrite each other. Serialize them.
- `create_provider` and `update_provider` no longer drop limit inputs. `usage_limit_type` and `periodic_reset` on their own used to be discarded while the call reported success, and a lone `rate_limit_value` or `rate_limit_unit` was silently ignored. Updates now forward only the usage fields you pass, and a half rate-limit pair is rejected.
- `promote_prompt` into an existing target now replaces the target's version with the source version. It used to patch, so a source with no tools left the target's old `tools` and `tool_choice` in place. It also fails before writing when the source version has no model (`model`, `ai_model_id` or `finetune_id`), string or virtual key, and carries whichever model field the source has into the replacement.
- Clerk v2 session tokens now decode correctly. The role comes from `o.rol` without its `org:` prefix, so `CLERK_ALLOWED_ROLES=org:admin` never matched, and permissions packed into `fea`, `o.per` and `o.fpm` were dropped, so `CLERK_REQUIRED_PERMISSIONS` could never be met. Both are rebuilt the way Clerk's own parser does it. v1 tokens with flat `org_*` claims keep working. On v2 tokens, top-level `permissions` and `roles` arrays (custom session-template claims) still count toward `CLERK_REQUIRED_PERMISSIONS` and `CLERK_ALLOWED_ROLES`, next to the decoded `o` claims.
- The tool result size cap now covers error results too. A very large upstream error message used to skip it and come back at full size.
- `update_api_key` sent `reset_usage` as a number, but the Portkey API takes a boolean. It now accepts `true`/`false`, as `update_provider` does.

### Security

- `/ready` no longer returns the upstream Portkey error text when `MCP_READY_CHECK_MODE=portkey`. The route is unauthenticated, so the message could expose admin-key state. It returns a fixed `Upstream readiness check failed` and logs the details server-side.
- Clerk auth mode rejects pending sessions (`sts: "pending"`). Those sessions still have unfinished tasks such as MFA setup or a password reset, and the token was accepted anyway. Tokens with no `sts` claim still pass.
- Clerk auth mode now requires `CLERK_ALLOWED_SUBJECTS` or `CLERK_ALLOWED_ORGANIZATION_IDS`. A roles-only or permissions-only policy was accepted at startup, so an admin of any organization in the same Clerk instance could pass it. Roles and permissions still narrow the policy, but can't satisfy startup validation alone.
- Refreshed the root lockfile to Hono 4.13.19. Removed the osv-scanner ignores for GHSA-fc5q-39xc-vjpf and CVE-2026-112366, since the advisory was withdrawn on 2026-11-18.

## [0.16.4] - 2026-11-13

### Added

- MCP integration and server tools accept and return tags, including JSON-encoded list filters and `null` to clear tags.
- Config tools accept and return `auto_caching`, including `false` to disable it. API-key list and get results include `last_rotated_at` without exposing key secrets.

### Security

- Updated Hono to 4.13.16 and its Node adapter to 2.1.6 to resolve seven dependency alerts. Refreshed the root and website lockfiles with versions older than seven days.

### Fixed

- `list_configs` described `current_page` and `page_size` as working paging inputs, but Portkey ignores them for configs and returns the full list. Both inputs are still accepted, and their descriptions now say they're ignored.
- The website's starter pages linked the product reference at the 0.15 source instead of the current release. They now point at the pinned 0.16.3 commit, and a website test fails if a starter links any other commit.
- The "On this page" menu on docs pages did nothing in WebKit at small widths. WebKit moved focus as soon as a link was pressed, which closed the menu and moved the link away before the click landed. The menu now only closes on blur when you Tab out of it.

## [0.16.3] - 2026-11-02

Star History chart, Codecov coverage reporting, a smoke-suite outage fix and dependency patches. The catalog is unchanged at 194 tools across 22 domains.

### Added

- The README and the website homepage show a Star History chart for the repository. The homepage loads it from `api.star-history.com` in the visitor's browser, lazily and without a referrer, and `img-src` allows that origin.

### Changed

- Coverage is now reported through Codecov instead of Qlty. Qlty only grades maintainability. The 80% line-coverage gate still runs on every PR in the required `checks` job.
- Runtime dependency patches in the lockfile: `redis` 6.3.1, `express-rate-limit` 8.7.2 and `jose` 6.2.14. The website moves to fumadocs-core 16.17.9, fumadocs-mdx 15.4.10 and React 19.3.1.

### Fixed

- The live smoke suite now skips `ping` when Portkey returns a 502, 503 or 504, the same as every other endpoint, so an upstream outage doesn't fail CI.

## [0.16.2] - 2026-11-01

Collection paging fix, a note on config paging, and a site security.txt. The catalog is unchanged at 194 tools across 22 domains.

### Added

- The website serves `/.well-known/security.txt`, pointing at SECURITY.md and security@codeswhat.com.

### Fixed

- `list_collections` now sends `current_page: 0` when only `page_size` is set, because Portkey ignores `page_size` unless it comes with `current_page`.
- `list_configs` and ENDPOINTS.md now say that Portkey currently returns the full config list and ignores `current_page` and `page_size`. The tool still accepts both and does not slice client-side.
- Documentation pages without headings no longer reserve an empty table of contents column on desktop.

## [0.16.1] - 2026-10-31

Client setup corrections and a site redesign. The server catalog is unchanged at 194 tools across 22 domains.

### Changed

- The homepage follows the approved MCP-first design, with six client install tabs, a searchable tool browser using the published annotations, safety guidance, example prompts and FAQs.
- The hero uses the padded transparent assets. The looping animation loads only on wide screens and stays off under reduced motion.
- Documentation pages have an "On this page" navigation, including a mobile disclosure, and copy controls for each code block.

### Fixed

- The README's VS Code setup now uses the `servers` key and `type: "stdio"` that `.vscode/mcp.json` expects, and the Windsurf config path points at `~/.codeium/windsurf/mcp_config.json`.

## [0.16.0] - 2026-10-30

Node 26 runtime image, refused dot path segments, and a redesigned site at portkey.codeswhat.com. The catalog is unchanged at 194 tools across 22 domains.

### Changed

- The security assurance case limits its per-request authentication claim to MCP requests in bearer and Clerk modes, and names the health, readiness, status and auth-info routes that stay unauthenticated.
- The Docker image now runs Node 26, and CI also tests Node 26. Node 24 remains the minimum (`engines.node` is still `>=24`), and the npm package is still built on Node 24.
- The README footer links the CodesWhat logo to codeswhat.com, and the architecture guide, Vercel guide and security assurance case no longer call the SDK v2 implementation an unreleased candidate.
- The site's manual now follows the v0.15.2 release, and its release label and links read the manual pin instead of a hard-coded version.
- The site at portkey.codeswhat.com has a new design: an orchid and plum skin with self-hosted fonts, a replay of real stdio captures, favicon and social tags, a styled 404, and guide finder results in the page flow. Static assets are now cached.
- Internal site links now carry the trailing slash, so navigation no longer redirects.

### Security

- Path parameters of "." or ".." (including percent-encoded forms) are now refused before any request, so a tool can no longer be redirected to another Portkey endpoint and get past `PORTKEY_TOOL_DOMAINS` (e.g. `workspace_id` ".." reaching org user endpoints). Found by a Claude Security scan.
- The coverage workflow now runs dependency install and tests in a job without an OIDC credential, and uploads coverage from a separate job that runs no repository or dependency code. Found by a Claude Security scan.

## [0.15.2] - 2026-10-29

### Fixed

- The release workflow now waits up to 15 minutes for a new npm version to become visible before publishing to the MCP Registry. The 0.15.1 run gave up after 5 minutes, seconds before npm finished processing.

### Security

- Moving to MCP TypeScript SDK 2.4.0 and the Node adapter 2.1.2 pulls `@hono/node-server` 2.1.x, which clears GHSA-rmxm-3fg6-px4f. The server never used the affected `serveStatic`.

## [0.15.1] - 2026-10-27

### Added

- A Portkey marketing and documentation site under `website/`, built from the shared CodesWhat product web shell and published at https://portkey.codeswhat.com. It is not part of the npm package.
- Tests now check the auth and probe path classifiers against Express's own routing across generated path variants, and exercise the 10,000-element tool input budget.
- The site includes the full 0.15.0 manual (install and configuration, tool reference, compatibility, architecture, HTTP deployment, security, Prisma AIRS boundary, distribution, release verification), generated from the release tag with a drift check.
- The site's guide finder states that it searches titles and summaries only, docs pages show the release they document, and the site ships static security headers (including a Content-Security-Policy).
- Site pages are indexable with canonical URLs, and the site serves a robots.txt and sitemap.

### Changed

- The compatibility table now qualifies the 401 on GET and DELETE by authentication mode (it applies when `MCP_AUTH_MODE` is not `none`), and the release verification guide states the npm 9.5.0 minimum for `npm audit signatures`.

### Fixed

- The optional live smoke test reports Portkey 502, 503 and 504 responses as skipped with the status code instead of failing CI, and still fails when no endpoint passes.

## [0.15.0] - 2026-10-25

MCP specification `2026-07-28` support on the v2 SDK. The server speaks both protocol eras on one endpoint, so older clients keep working. HTTP session and GET replay storage is retired, which is breaking for operators who rely on replay or session affinity. The catalog is unchanged at 194 tools across 22 domains.

### Added

- Analytics workspace scoping through `include_all_workspaces` and `exclude_workspace_slugs` on all 25 analytics tools. Organisation keys can aggregate across workspaces; an explicit `workspace_slug` keeps precedence. Cache summary and provider groups accept organisation scope as an alternative to a single workspace.

### Changed

- Move to MCP SDK v2: serve modern `2026-07-28` and older clients on the same HTTP/stdio endpoint, with exact SDK pins. HTTP session/GET replay storage is retired; obsolete settings warn without logging values. Retain authentication, Origin/host/body guards, Redis rate limiting, tool filters and the concurrent-request bound. Static catalog hints are private for 60 seconds; unused change-notification capabilities are disabled. See `COMPATIBILITY.md` for interrupted-mutation recovery and the warning, ignored-setting and removal boundary, all of which start in this release.

## [0.14.1] - 2026-10-25

### Security

- Refresh the dependency lock to patched `body-parser` 2.4.0, `fast-uri` 3.1.9, `hono` 4.13.13, and `ip-address` 10.7.4. The full npm audit reports no vulnerabilities.

### Changed

- Classify test harnesses separately in Qlty maintainability reports, limit ordinary Renovate work to one concurrent PR and one new PR per hour with dashboard admission, and make CodeRabbit reviews explicit rather than automatic per push. Required checks, coverage gates, and urgent security updates are unchanged.
- Enforce the free standalone Qlty CLI in CI, the full local pipeline, and pre-push while retaining existing required checks, coverage reporting, and Cloud badges. Keep duplication and complexity reports advisory. Use a JSON Docker health check and the existing numeric runtime user to clear the CLI baseline.
- Update npm to 12.2.1 and the pinned CodeQL action to 4.39.0. Other non-security updates retain the seven-day minimum release age.
- Aligned the README, roadmap, contribution flow, release guide, and catalog records after 0.14.0. Added a packaged compatibility and deprecation reference that keeps current settings distinct from the unassigned MCP migration.
- Corrected the single-container Docker HTTP example to explicitly acknowledge in-memory production rate limiting.
- Updated the release-only MCP publisher to 1.8.1 and pinned the LobeHub maintenance CLI to 0.0.41. Runtime dependencies and the published package version are unchanged.

### Fixed

- Normalize Docker transport selection like the server configuration and health probe, so surrounding whitespace in `MCP_TRANSPORT` does not start the wrong entry point.

## [0.14.0] - 2026-10-16

Security maintenance and Portkey October control-plane coverage. The catalog
increases from 184 to 194 tools across 22 domains; MCP clients should refresh
`tools/list`. The supported wire protocol remains unchanged.

### Security

- Upgrade the MCP SDK to 1.32.1 and enable a 10,000-element tool input budget
  before schema validation, covering nested arrays and object members. This
  addresses GHSA-46jr-4wx8-v453 for HTTP deployments; the existing 1 MB HTTP
  body limit and authentication gate remain in place.
- Upgrade Express to 5.3.0 and refresh the dependency lock, including patched
  `proxy-addr` and development-only `smol-toml`. The full npm audit is clear.

### Added

- Five access-policy tools to create, list, inspect, replace, and delete
  workspace allow/deny rules for users, groups, agents, MCP tools, and provider
  models. Updates require current versions and complete subjects and targets;
  version conflicts return errors without retrying.
- Five organisation egress-allowlist tools for custom-host trust. Nullable
  descriptions can be cleared; updates require a recognized field. These use
  the hosted `/v2` management base, where the configured credential reaches
  the permission check; `/v1` returns the inference gateway fallback despite
  the public OpenAPI declaring that base.
- Contract fixtures, protocol inventory, read-only smoke discovery, and fixture
  recording support for both new domains.

### Fixed

- Normalize hosted access-policy numeric boolean fields and the `acces` object
  spelling to the published contract. Keep compiler internals out of returned
  policy summaries and details. Verified create/read/update/version-conflict/
  delete behavior with a disposable disabled policy, then removed it.
- Normalize integration custom-model markers `0`/`1` to booleans and preserve
  explicit null markers; clarify that SCIM workspace filters use UUIDs.

### Changed

- Correct the Prisma AIRS interoperability guide: a public management
  specification is now available, with separate authentication and management
  bases and fewer supported domains. A credentialed adapter remains separate
  work; changing `PORTKEY_BASE_URL` is insufficient.
- Refresh the Node 24.22 Docker image, pinned workflow actions, npm/toolchain
  dependencies, and Biome/Qlty alignment. Move Renovate to `dev/0.14` with a
  consistent dependency manifest and lockfile.
- Keep the existing MCP v2 migration schedule and its earlier triggers.

## [0.13.0] - 2026-10-02

Portkey control-plane additions from the 2026-09-16 OpenAPI. The catalog grows
from 181 to 184 tools, so MCP clients should refresh `tools/list`.

### Added

- `get_analytics_group_mcp`, `get_analytics_group_a2a`, and
  `get_analytics_group_workspaces` grouped analytics views. They're
  Enterprise-gated like the other group tools.
- `deployment_id` filter on every analytics tool (comma-separated deployment
  UUIDs), with a `deployment_ids` array alias.
- `tags` on `list_integrations` (filter), `create_integration`, and
  `update_integration` (omit to leave alone, a map to replace, `null` to clear).
  Integration tag keys aren't restricted, because the API doesn't restrict them.
- Nested collections: `create_collection` takes `parent_collection_id`;
  `get_collection` returns `parent_collection_id` and `child_collections`, and
  `list_collections` returns `parent_collection_id`.

### Changed

- The guardrail MCP-server mapping tools say they need a guardrail with target
  `mcp_tools`, and `GuardrailSummary.target` is optional as in the OpenAPI.
- ENDPOINTS.md marks routes the public OpenAPI doesn't document (SCIM groups,
  organisation guardrail defaults, workspace exclusions, log-export field
  restrictions) and notes that deployments use the `/v2` base.
- `SECURITY.md` names the supported line: the latest published minor on npm.
- Renovate's base branch moves to `dev/0.13`.

### Fixed

- The Redis availability probe in the integration tests times out when Redis
  accepts a connection but never answers, and ordinary-response fetch tests no
  longer share the 50 ms deadline meant for delayed-response cases.
- The live smoke run checks guardrail MCP-server mappings only against an
  `mcp_tools` guardrail.

## [0.12.2] - 2026-10-02

Documentation and packaging follow-up to 0.12.1. No runtime behavior changes.

### Added

- `npm run verify:generated` fails when regenerating would change
  `ENDPOINTS.md` or `lhm.plugin.json`. It runs in `npm run ci` and in the CI
  workflow.

### Changed

- Raise the dependency floors to the tested versions: `@modelcontextprotocol/sdk`
  `^1.31.0` and `zod` `^4.6.5`. Resolved versions don't change.
- Document `PORTKEY_ORGANISATION_ID` for the live smoke suite, add the missing
  variables to the README environment reference, and describe the actual
  release flow in `docs/RELEASE.md`.

### Fixed

- `ENDPOINTS.md`, which ships in the npm package, now carries the current
  `list_audit_logs` description. The row still described the old workspace or
  organization contract.

## [0.12.1] - 2026-10-02

Audit-log contract fix and dependency maintenance. The catalog stays at 181
tools, but `list_audit_logs` has a new input and output schema, so MCP clients
should refresh `tools/list`.

### Changed

- `list_audit_logs` now requires `start_time`, `end_time`, and
  `organisation_id`, as Portkey's OpenAPI does. It filters by `user_id`,
  `user_type`, `request_id`, `method`, `uri`, `client_ip`, `country`, and
  `response_status_code`; the `actor_id` and `resource_id` inputs are removed
  because the API has no such filters.
- Update the MCP SDK to 1.31.0, which includes the 1.30.1 request-body and
  JSON-RPC batch-length limits, along with zod, jose, express-rate-limit, the
  development toolchain, pinned workflow actions, the Redis CI image, and both
  Docker stages to Node.js 24.21.
- Track the Biome schema URL and the Qlty Biome plugin version in Renovate so
  they move with the Biome package.
- The zod 4.6 update tightens two generated input patterns. ISO 8601 timestamp
  inputs now need seconds (`2026-01-01T00:00:00Z`, not `2026-01-01T00:00Z`),
  and the email pattern is rewritten without lookaheads. Nullable string
  inputs are now emitted as `"type": ["string", "null"]`. This note was added
  after 0.12.1 was published. The npm package doesn't include `lhm.plugin.json`;
  the `v0.12.1` tag carries the older manifest, while the LobeHub listing was
  published from the regenerated one.

### Fixed

- Read audit-log records from the `records` key and return the fields the
  published contract defines (`timestamp`, `method`, `uri`, `request_id`,
  `user_id`, `user_type`, `response_status_code`, `client_ip`, `country`, and
  the request body, query, and headers). The tool previously read `data` and
  mapped fields that aren't in the contract. The route is Enterprise-gated, so
  this is verified against the specification and a documentation-derived
  fixture, not a live capture.

### Security

- Update `ip-address` to 10.7.3 and `fast-uri` to 3.1.8, clearing the moderate
  advisories in the HTTP rate limiter's and the MCP SDK's dependency trees
  (GHSA-2vr4-cq9g-pvrc, GHSA-rpw4-54j3-4h4q, GHSA-hrr3-gc8f-f4qj).

## [0.12.0] - 2026-09-08

Portkey control-plane compatibility and runtime-hardening release. The catalog
grows from 178 to 181 tools, so MCP clients should refresh `tools/list`.

### Added

- Add list, complete replacement, and single-server upsert tools for guardrail
  MCP-server mappings, plus the documented `llm` and `mcp_tools` guardrail
  targets and their target-specific validation.
- Add deployment tag filtering and create/update support, including distinct
  omitted, replacement-map, and explicit-clear update semantics.
- Expand usage-policy updates with description, replacement conditions,
  periodic reset days, and nullable next-reset timestamps without widening the
  create contract.
- Publish a maintained distribution inventory covering owner-controlled MCP
  records, stale downstream mirrors, the Awesome MCP Servers submission, and
  the Docker Catalog and Smithery decisions.

### Changed

- Mark external MCP server instructions as untrusted self-reported result data
  with explicit provenance while preserving the upstream value for review.
- Move Renovate to `dev/0.12`; update the Redis CI image, pinned workflow
  actions, development toolchain, Biome/Qlty alignment, and both Docker stages
  to Node.js 24.20.0.
- Exercise LobeHub generation behavior against all 181 runtime tools, including
  paginated discovery and refusal to publish a shrinking catalog.

### Fixed

- Keep outbound request deadlines active while success and error response
  bodies are consumed, not only until response headers arrive.
- Treat `page_size` without `current_page` as Portkey's zero-based first prompt
  page so the requested bound and continuation metadata agree.
- Make Redis availability probes bounded and non-reconnecting, fail closed in
  CI, and retain local skips when a developer has no Redis service.

## [0.11.6] - 2026-09-08

Maintenance release for dependency automation and test assurance. Runtime source
and the 178-tool catalog are unchanged, so MCP clients do not need to refresh
`tools/list`.

### Changed

- Target Renovate pull requests at the active `dev/0.11` branch instead of
  protected `main`, with a regression assertion that prevents the release lane
  from drifting back to direct-main dependency updates.
- Replace disabled certificate validation in the native HTTPS end-to-end test
  with an IP-SAN certificate trusted through its generated CA. This keeps the
  positive TLS path covered without weakening verification.

## [0.11.5] - 2026-09-08

Dependency-only release. No source changes and the tool catalog is unchanged,
so MCP clients do not need to refresh `tools/list`.

### Security

- Bump `fast-uri` (transitive via `ajv` from `@modelcontextprotocol/sdk`) from
  3.1.5 to 3.1.7. Clears GHSA-5jgf-p345-68v8, GHSA-f65p-4m7j-42xc,
  GHSA-fph4-wmhf-6fwf, and GHSA-jqff-g426-hqxp (host confusion and SSRF via
  hostname normalization).
- Bump `qs` (transitive via `express`) from 6.15.3 to 6.16.0. Clears
  GHSA-4mjr-xmp4-gh2g (denial of service via attacker-controlled `isBuffer`)
  and GHSA-x5fp-wj9c-mxmx (array-limit bypass via bracket-key comma parsing).

## [0.11.4] - 2026-09-07

Bug-fix release for the HTTP transport's programmatic shutdown. The tool
catalog is unchanged, so MCP clients do not need to refresh `tools/list`.

### Fixed

- Close the HTTP(S) listener from `closeHttpApp()`. It only tore down sessions,
  the event store, and the rate-limit store, so a host that stopped the runtime
  through the exported lifecycle API and started it again on the same port
  failed with `EADDRINUSE`. The listener now closes after those resources, even
  when one of them throws, and the signal-driven shutdown path no longer
  double-closes it.

### Changed

- Cover native HTTPS end to end. The HTTP runtime suite now starts the real
  listener with a generated certificate and completes a TLS request against it
  instead of only checking the reported TLS metadata over plain HTTP. The
  self-signed certificate helper moved to `tests/helpers/` so both HTTP suites
  share it.

## [0.11.3] - 2026-09-07

Bug-fix release for the `list_*` pagination schemas. Four tools accepted an
unbounded or zero `page_size` and two SCIM tool descriptions still claimed the
rest of the catalog paged from 1, so MCP clients should refresh `tools/list` to
pick up the corrected parameter schemas. No runtime routes changed.

### Fixed

- Cap `page_size` at 100 and require at least 1 on `get_analytics_group_providers`,
  `list_usage_limits`, and `list_workspace_members`, and reject `page_size: 0`
  on `list_all_users`. Every sibling `list_*` tool already enforced those bounds,
  so these four were hand-copied schemas that had lost their constraints and
  could pull an uncapped page into the MCP transcript.
- Drop the stale claim on the SCIM `page` parameter that other list tools use a
  1-based `current_page`. 0.11.2 made every `current_page` zero-based and
  updated all 28 of their descriptions, but missed the two SCIM descriptions
  that cross-reference them, so the catalog contradicted itself.

### Changed

- Define `current_page` and `page_size` once in the shared schema module and
  reuse it across all 16 paginated tool modules, keeping each tool's own
  parameter description. The two intentional larger caps (500 on
  `list_mcp_server_connections`, 1000 on `list_mcp_integrations`) are unchanged.
- Fail the HTTP test suite on CI when `openssl` is missing instead of skipping
  the only cross-principal session isolation test.

## [0.11.2] - 2026-08-28

Bug-fix release. Eight tools were calling Portkey admin routes that have moved
to `/v2`, and paginated `list_*` tools could not reach their first page. MCP
clients should refresh `tools/list` to pick up the corrected `current_page`
schemas.

### Fixed

- Route deployments, organisation guardrail defaults, and SCIM groups to the
  `/v2` admin base. On `/v1` these paths fall through to the gateway's generic
  "x-portkey-config or x-portkey-provider header is required" response, which
  is indistinguishable from a nonexistent route, so `list_deployments`,
  `register_deployment`, `get_deployment`, `update_deployment`,
  `archive_deployment`, `get_organisation_defaults`,
  `update_organisation_defaults`, and `list_scim_groups` were all dead. The
  `/v2` base is derived from the configured base URL, so a self-hosted
  `PORTKEY_BASE_URL` keeps working.
- Accept `current_page: 0` on the 15 `list_*` schemas that required a positive
  integer. The Portkey API pages from 0, so the documented minimum of 1
  silently returned the second page and made the first page unreachable.
- Start `migrate_prompt` and `promote_prompt` exact-name lookups at page 0
  instead of page 1, which skipped the first page of candidate matches.
- Stop `list_prompts` reporting `has_more`, `next_page`, and `next_offset` when
  no `current_page` was supplied. The API returns every record in one payload
  in that case, so the advertised next page did not exist.

### Changed

- Describe every `current_page` parameter as zero-based. One schema documented
  "starts at 1", which was wrong in the opposite direction.
- Stop treating the gateway catch-all for deployments, SCIM groups, and
  organisation defaults as an expected smoke-test skip. It masked the wrong
  base URL rather than a genuinely unavailable route.

## [0.11.1] - 2026-08-28

Maintenance release for repository automation, dependency locks, and current
compatibility documentation. Runtime source and the 178-tool catalog are
unchanged, so MCP clients do not need to refresh `tools/list`.

### Changed

- Verify the downloaded actionlint archive against the SHA-256 published with
  its upstream release instead of executing a downloader script.
- Isolate automatic tag creation and release dispatch in separately permissioned
  jobs while keeping the full release path unattended after protected merge.
- Refresh stable transitive dependencies after the configured seven-day release
  age, with dependency review and npm audit remaining clean.
- Revalidate the official Portkey OpenAPI and Prisma AIRS boundary, regenerate
  the endpoint catalog, and submit the moved Awesome MCP Servers listing update.

## [0.11.0] - 2026-08-27

Whole-application remediation and Portkey Admin API compatibility release. The
inventory grows from 171 to 178 tools across 20 domains, so MCP clients should
refresh `tools/list`. Existing tool names remain available, but several schemas
and response envelopes now match Portkey's current published contracts.

**HTTP operator action:** `MCP_TRUST_PROXY=true` is no longer accepted because
it trusts forwarding headers from every peer. Configure an exact nonnegative hop
count or a trusted proxy subnet instead. In-memory replay now also defaults to
10,000 events and 64 MiB; override the documented caps only after sizing the
single-process deployment.

### Added

- Add five Enterprise/self-hosted deployment-management tools for registration,
  reads, updates, and archival, including warnings around one-time credentials.
- Add cache-summary and provider-grouped analytics with current filters,
  ordering, columns, totals, and pagination.
- Add fixture-backed contracts for deployments, analytics, rate and usage
  limits, and MCP integrations, plus an expanded credentialed read-only smoke
  suite that distinguishes expected permission/hosted-route skips from failures.
- Generate and verify the complete endpoint matrix, README categories,
  Enterprise-gated inventory, and LobeHub capability manifest from the tool
  registry.

### Changed

- Align rate and usage policies, Virtual Keys, API keys, users, invitations,
  workspaces, members, and MCP integrations with the current public OpenAPI.
- Preserve raw-template state and typed prompt variables through create, update,
  version history, migration, and promotion workflows.
- Return truthful config and workspace-member acknowledgements, parse serialized
  config versions, and load real prompt version history.
- Gate every publication job on protected-main ancestry and the protected
  `release` environment. npm publication uses the environment-bound OIDC trusted
  publisher and never needs a long-lived GitHub secret.

### Fixed

- Compare every supplied prompt execution field during migration, honor explicit
  promotion overrides, and page exact-name searches until the target is found.
- Coalesce concurrent readiness probes, cache brief failures, add adaptive replay
  polling backoff, and bound the indexed in-memory event store by count and bytes.
- Return JSON-RPC internal errors for stateful replay failures, release replay
  leases on every failure path, and remove the duplicate fixed-window limiter.
- Parse IPv6 private, mapped IPv4, link-local, and unspecified addresses
  numerically; validate trust-proxy settings before starting HTTP.
- Preserve zero analytics bounds, map user pagination correctly, move integration
  slugs into query data, and log the resolved rate-limit configuration.
- Start the HTTP executable correctly through installed package symlinks and
  smoke-test the exact packed archive before granting OIDC publication access.

## [0.10.1] - 2026-08-23

Maintenance release: documentation, CI, and dependencies. No source changes, so tool inventory is unchanged at 171 and `tools/list` output is byte-identical to 0.10.0. Nothing about server behavior changes; no client needs to re-sync.

### Changed

- Reflow the README into the codified Product shape: a header stack (logo, title, one-line grabber, three-row badge wall), emoji removed throughout, and deep reference tables moved into collapsible `<details>` sections. Content is reorganized, not rewritten.
- Move the Qlty coverage upload out of the reusable `ci.yml` into a standalone `coverage.yml`. The release workflow gates on `ci.yml` through `workflow_call`, and GitHub validates a reused workflow's requested permissions against the caller's grant in a single startup preflight, before any per-job condition. A coverage job's OIDC `id-token` request inside `ci.yml` therefore rejected the whole release run at startup once, silently. Keeping the OIDC-bearing job outside the reusable boundary removes that coupling. The 80% line-coverage gate stays enforced on the required CI check.
- Update dependencies: non-major npm packages, Node.js to 24.19.0 in the Dockerfile, and non-major GitHub Actions. Lockfile refreshed.

### Added

- `AGENTS.md`, noting that `greptile.json` keeps Greptile on-demand: it reviews a pull request only when the `second-opinion` label is applied, while CodeRabbit reviews every PR automatically.
- `greptile.yml`, a label-triggered workflow that summons Greptile for a second-opinion review.
- A Community section in the README routing questions to Issues and Discussions.

## [0.10.0] - 2026-08-22

Security and correctness release from a multi-agent whole-application review, weighted to the streamable-HTTP transport. Tool inventory is unchanged at 171 and `tools/list` output is byte-identical to 0.9.0, so no client needs to re-sync schemas. The stdio transport most people use is unaffected except for a clearer error when `PORTKEY_API_KEY` is missing. Everything below was independently verified against the code before shipping; the review also found the rate-limiter overflow-bucket behaviour and per-session tool registration were already correct and left them alone.

### Fixed

- Stop leaking stateful session reservations when the MCP transport rejects an `initialize` request. The reservation that guards `MCP_MAX_SESSIONS` was released only in a `catch`, but the SDK transport _returns_ a 406/415/400 for a bad `Accept` header, content-type, protocol version, or JSON-RPC body instead of throwing, so the release never ran. About `MCP_MAX_SESSIONS` malformed initializes from a single authenticated caller permanently exhausted stateful capacity for every tenant until restart. The release now runs in a `finally`, gated so a session that actually initialized is never double-released.
- Rate-limit `/mcp/` and `/MCP` like `/mcp`. Express 5 routes those forms to the same handler, but the rate limiters compared the path with exact string equality while auth used a looser `startsWith`, so failed-credential requests to a trailing-slash or uppercase path consumed no rate-limit bucket, and `/MCP` skipped the auth gate entirely and then 500'd on an unset principal. A shared `isMcpRequestPath` matcher (case-insensitive, one trailing slash) now backs both rate limiters and the auth gate, matching the router. The same fix was applied to the `/health` and `/ready` skips, which had the identical exact-string pattern.
- Rate-limit and authenticate before parsing the request body. `express.json` ran ahead of the rate limiters and auth, so a malformed or oversized POST error-skipped straight to the parse-error handler without being counted or authenticated. The parser now runs after host/origin validation, both rate limiters, and auth, and still before the route handler that needs the parsed body.
- Bound Redis event-store commands with a command timeout. `storeEvent` and event replay sit on the request-critical path and waited on Redis with no deadline, so a stalled-but-connected Redis hung MCP requests indefinitely. Commands now honour `MCP_EVENT_STORE_COMMAND_TIMEOUT_MS` (default 5000; `0` restores the old unbounded behaviour).
- Close two SSE replay races. The stateless replay concurrency cap checked capacity before an `await`, letting a concurrent burst slip past it; the slot is now reserved synchronously. The stateful replay path never took the managed replay lease the stateless path uses, so overlapping resumes for one session could double-replay and race the live stream mapping; it now acquires the lease before delegating to the transport.
- Make CORS agree with the origin gate. `cors()` received the raw allow-list and matched origins by exact string, while the 403 origin gate treats a portless allow-list entry as any-port, so a browser client on a non-default port passed the gate but got no `Access-Control-Allow-Origin` header. CORS now reuses the same `validateOrigin` matcher, staying fail-closed.
- Return an actionable error when `PORTKEY_API_KEY` is unset instead of an opaque upstream 401. The missing key is still replaced by a placeholder so tool discovery works without credentials, but an authenticated tool call now fails with "PORTKEY_API_KEY is not configured" before any network call, and the stdio server logs a one-line warning to stderr at startup.

### Added

- `MCP_EVENT_STORE_COMMAND_TIMEOUT_MS` — Redis command timeout for the event store, in milliseconds. Defaults to 5000; set to `0` for no timeout.
- Regression tests for every fix above, including end-to-end session isolation between two distinct Clerk principals against a live server, reserved-capacity release after a rejected initialize, the trailing-slash and uppercase rate-limit paths, and concurrent SSE replay.

## [0.9.0] - 2026-08-10

Cross-field argument validation now reads the same on every tool that has it. Tool inventory is unchanged at 171 and `tools/list` output is byte-identical to 0.8.0, so no client needs to re-sync schemas. The error _text_ a client sees for these ten tools does change; anything matching on the old strings needs updating.

### Fixed

- Render schema validation failures as a readable sentence instead of a serialized issue array. `ZodError.message` is a JSON dump, and tools that validated with `superRefine` surfaced it verbatim, so a caller got `Tool "create_api_key" failed: [\n {\n "code": "custom", ...` where the useful part — the field and what it wants — was buried in escaped noise. Issues are now flattened to `field: message`, joined with `; `.
- Distinguish a bad argument from a broken tool. Validation failures now read `Invalid arguments for "<tool>": <what is wrong>`; genuine tool failures keep `Tool "<tool>" failed: <reason>`. Previously both used the failure wording.

### Changed

- Route every cross-field validation rule through one pattern: the raw shape stays the registered `inputSchema`, and a sibling `superRefine` schema is parsed inside the handler. Ten tools were split across three behaviours before this — `create_config`, `update_integration_workspaces`, `create_prompt_label`, `create_mcp_integration`, `create_prompt`, and `migrate_prompt` returned hand-written strings from manual `if` checks; `get_log` and `create_scim_workspace_mapping` registered the refined schema directly and answered with the SDK's unenveloped `MCP error -32602` text; only `create_api_key` used the pattern now standard. Registering the refined schema carried no benefit, since a `superRefine` has no JSON Schema representation and never reached `tools/list`.

## [0.8.0] - 2026-08-09

Code-health release from a full-application review across security, performance, quality, and testing. No tools were added or removed; the inventory stays at 171. Security review found no exploitable issues. The tracked findings, including the ones deliberately not acted on, are recorded as Phase 6 in `ROADMAP.md`.

### Added

- Cover the Clerk authentication success path, which previously had no test anywhere: the suite now mints a real RSA keypair, signs a real JWT, serves a matching JWKS, and asserts the middleware admits the request with a correctly populated principal. The former placeholder asserted nothing while claiming the contract was covered elsewhere.
- Drive `BaseService` through real 4xx JSON and 5xx non-JSON upstream error bodies, and exercise the unauthenticated public-catalog path including an assertion that no API key header is sent.
- Add behavioural coverage for nine API/virtual key tool callbacks and five user-invite tool callbacks, plus representative analytics callbacks and a table walk that pins every generic-graph registration to its service method.
- Add unicode, null-byte, RTL-override, and script-like string coverage through path-segment encoding and free-text parameters, and cover the 413 payload-too-large response.

### Changed

- Add `jsonResult()` and route all 173 tool result envelopes through it instead of hand-rolling the same JSON block per handler, and drop the stringify-then-reparse round-trip that rebuilt `structuredContent` from text already serialized from the same object.
- Register the eight generic graph analytics tools from a table rather than eight identical bodies, and extract virtual-key and API-key response formatters in line with the convention every sibling tool module already followed.
- Split `createHttpAppRuntime` into pure wiring plus nine named route-handler factories. Status codes, error bodies, headers, log lines, middleware order, and the session reservation lifecycle are unchanged.
- Document tool-domain scoping as the primary lever on client context cost, not only an access-control setting.

### Fixed

- Validate `user_id` as a UUID on `get_workspace_member`, `update_workspace_member`, and `remove_workspace_member`. Previously only `add_workspace_member` did, so a malformed ID on the other three reached the Portkey API and surfaced as a raw upstream error instead of an actionable local one.
- Return a real success payload from `delete_collection` and `delete_config` when Portkey answers with `204 No Content`. `BaseService` fabricated an empty object typed as a full response, so `success` read back as `undefined` and was dropped from the result entirely.
- Describe the SCIM `page` parameter as zero-based. Every other list tool takes a 1-based `current_page`, and nothing flagged the difference, so a client generalizing from the other tools would mis-paginate.

## [0.7.0] - 2026-08-09

### Added

- Resume compatibility and API-coverage development with 15 current Portkey tools: organisation guardrail defaults and directional workspace exclusions; single-log reads and log-export field restrictions; SCIM group search and workspace-mapping CRUD; MCP server connection listing/disconnect; and public model-pricing lookup. The inventory now contains 171 tools.
- Cover current integration schemas for Secret Reference mappings, pricing adjustments, default-provider creation, global workspace access/overrides, custom and fine-tuned models, per-model headers/hosts, and static model pricing. MCP integrations now expose Secret Reference mappings as well.
- Add contract-first regression tests for every new service path and tool payload plus a tool-quality gate for decision-oriented descriptions, documented fields, titles, and accurate MCP annotations.
- Add a Glama TDQS-aligned release preflight that inspects the built MCP `tools/list` output for description hard gates, parameter documentation, output schemas, annotations, and selection guidance; run it in both local and hosted CI.
- Add `docs/PRISMA_AIRS_INTEROPERABILITY.md` with the supported Portkey/Prisma AIRS coexistence model and criteria for a future native Prisma AIRS adapter.

### Changed

- Replace the stale post-acquisition maintenance warning with active compatibility status. Portkey remains the supported API contract; Prisma AIRS/Strata Cloud Manager is documented as a separate, non-drop-in management surface.
- Normalize current integration model/workspace list response keys while retaining the MCP result shape, and route public model-pricing reads through Portkey's unauthenticated non-`/v1` catalog origin.
- Mark organisation-governance, Logs Export, and SCIM tools as enterprise-gated in MCP descriptions, including the documented organisation and log-export API-key scopes.
- Synchronize npm, MCP Registry, and LobeHub release metadata; package the local documentation linked from the README; document Glama's tag-driven refresh; and allow the credentialed staging smoke suite to run in CI.
- Follow LobeHub's claimed-listing workflow: regenerate every MCP capability array and use `plugin update` for new marketplace versions, retaining the former publish script as an alias.

### Fixed

- Accept SCIM mapping/group page `0` as Portkey's first page, explain that a group name can pre-create the Portkey SCIM group, and clarify that deleting a workspace mapping leaves already provisioned members in place.

## [0.6.3] - 2026-08-04

Security patch for two advisories published against transitive dependencies of `@modelcontextprotocol/sdk` shortly after 0.6.2 was cut. No Portkey Admin API or MCP tool-surface changes; the 156-tool inventory is unchanged.

### Security

- Upgrade transitive `fast-uri` to 3.1.5, closing a high-severity host-confusion advisory triggered by a backslash authority introducer. Reached through `ajv`. This is a distinct bypass from the `fast-uri` issue patched in 0.6.1.
- Upgrade transitive `hono` to 4.13.0, closing a medium-severity ReDoS in the CORS middleware via the `Access-Control-Request-Headers` header. Reached through `@hono/node-server` and the SDK directly.

Both are lockfile-only resolution bumps; no declared dependency ranges changed. GitHub Dependabot reports no remaining alerts.

## [0.6.2] - 2026-08-04

Maintenance and dependency-security patch. No Portkey Admin API or MCP tool-surface changes; the 156-tool inventory is unchanged.

### Security

- Upgrade transitive `ip-address` to 10.4.0, closing two medium advisories reached through `express-rate-limit`. A CIDR suffix on a parsed address suppressed special-use classification, and IPv4-mapped and NAT64 IPv6 addresses were misclassified; both allowed SSRF and trust-boundary checks to be bypassed. GitHub Dependabot reports no remaining alerts.

### Changed

- Update non-major npm dependencies: `@biomejs/biome` 2.5.6, `express-rate-limit` 8.6.1, `jose` 6.2.7, `knip` 6.29.0, and `redis` 6.2.0.
- Move the CI Redis service image to `redis:8.8-alpine`.
- Bump the pinned `packageManager` to `npm@12.0.2`. This is a build-tooling pin only and does not affect the published package; npm 12 requires Node `^22.22.2 || ^24.15.0 || >=26`, which the Node 24 toolchain used in CI and the Docker image already satisfies.

### Removed

- Drop the unused `BaseService` and `validateUrl` re-exports from the services barrel. Neither was ever imported through it, and knip 6.29 flags them. Both remain exported from `src/services/base.service.ts`, where every consumer already imports them.

## [0.6.1] - 2026-07-28

Maintenance and dependency-security patch. No Portkey Admin API or MCP tool-surface changes; the 156-tool inventory is unchanged.

### Security

- Upgrade `@modelcontextprotocol/sdk` to 1.30.0, allowing the patched `@hono/node-server` 2.0.12 and closing the Windows encoded-backslash path-traversal advisory (GHSA-frvp-7c67-39w9).
- Upgrade transitive `fast-uri` to 3.1.4, closing the host-confusion advisory (GHSA-v2hh-gcrm-f6hx). GitHub Dependabot and `npm audit` report no remaining vulnerabilities.

### Fixed

- Resolve the verified npm tarball artifact to an absolute path before publishing, preventing npm from misinterpreting the relative tarball path as a GitHub repository shorthand.

### Changed

- Update non-major npm dependencies and pinned GitHub Actions, including `actions/setup-node` 7.0.0 and `actions/checkout` 7.0.1.

## [0.6.0] - 2026-07-20

Security-hardening release. Remediates all eight findings (two high, four medium, two low) from the 2026-07-20 best-practices review; each fix ships with regression tests or configuration assertions. See [security_best_practices_report.md](./security_best_practices_report.md) for the full evidence and verification log. No Portkey Admin API tool surface changes — the 156-tool inventory is unchanged.

**Several changes are breaking for HTTP/hosted deployments and require operator action:**

- Production Redis (`MCP_EVENT_STORE=redis` / `RATE_LIMIT_STORE=redis`) now requires a `rediss://` URL on non-loopback hosts.
- Redis replay now requires `MCP_EVENT_ENCRYPTION_KEY` (base64 32-byte AES key; generate with `openssl rand -base64 32`).
- Clerk mode now requires at least one authorization policy (`CLERK_ALLOWED_SUBJECTS`, `CLERK_ALLOWED_ORGANIZATION_IDS`, `CLERK_ALLOWED_ROLES`, or `CLERK_REQUIRED_PERMISSIONS`); a valid JWT alone is no longer sufficient.
- Production HTTP must choose a rate-limit topology explicitly: `RATE_LIMIT_STORE=redis`, or `RATE_LIMIT_SINGLE_PROCESS=true` for a single long-lived process.
- Outbound Portkey calls are HTTPS-only by default; a plaintext self-hosted gateway now needs `PORTKEY_ALLOW_INSECURE_HTTP=true` in addition to `PORTKEY_ALLOW_PRIVATE_BASE_URL`.
- `MCP_EVENT_TTL_SECONDS` default drops from `3600` to `300`.

### Security

- **SEC-001 (High):** `PORTKEY_TOOL_DOMAINS`/`MCP_TOOL_DOMAINS` is now a hard server-side allowlist. The HTTP `?tools=` query can only narrow it; a requested domain outside the configured set is rejected instead of silently overriding it, closing an authorization bypass where a caller could re-enable excluded key/user/secret mutation tools.
- **SEC-002 (High):** Clerk mode now authorizes the verified subject rather than granting the shared `PORTKEY_API_KEY` to any valid token. It requires at least one explicit subject/organization/role/permission policy, evaluates every configured constraint, and attaches a normalized principal to the request. **Breaking:** existing Clerk deployments must add a policy.
- **SEC-003 (Medium):** Sessions, in-memory and Redis replay events, per-stream leases, and replay cursors are bound to an opaque principal digest and equality-checked on every POST/GET/DELETE/replay. Raw session and event IDs are no longer logged; logs use capability fingerprints.
- **SEC-004 (Medium):** Credentialed Portkey requests use `redirect: "manual"` so `x-portkey-api-key` can never follow a redirect to another origin, and default to HTTPS. **Breaking:** plaintext private gateways require the new `PORTKEY_ALLOW_INSECURE_HTTP=true` opt-in alongside `PORTKEY_ALLOW_PRIVATE_BASE_URL`.
- **SEC-005 (Medium):** Redis replay payloads are encrypted with AES-256-GCM using `MCP_EVENT_ENCRYPTION_KEY`, non-loopback production Redis requires `rediss://`, events carry an enforced owner, and default retention drops to 300 seconds. **Breaking:** `redis://` in production and a missing encryption key are now rejected.
- **SEC-006 (Medium):** Renovate enforces a repository-wide seven-day minimum release age and no longer automerges lockfile maintenance or devDependency updates. The release pipeline packages the tarball in a non-OIDC job and publishes only that verified artifact.
- **SEC-007 (Low):** Added a distributed rate limiter — an atomic pre-authentication bucket keyed by normalized trusted IP and a post-authentication bucket keyed by principal plus IP, both Redis-backed and IPv6-subnet-normalized. **Breaking:** production must set `RATE_LIMIT_STORE=redis` or `RATE_LIMIT_SINGLE_PROCESS=true`; the process-local limiter remains only as defense in depth.
- **SEC-008 (Low):** The runtime container removes npm, npx, and npm's global module tree after installing production dependencies, dropping the bundled `tar`/`undici` advisories from the image.

### Added

- `PORTKEY_ALLOW_INSECURE_HTTP`, `MCP_EVENT_ENCRYPTION_KEY`, `RATE_LIMIT_STORE`, `RATE_LIMIT_SINGLE_PROCESS`, `RATE_LIMIT_REDIS_URL`, `RATE_LIMIT_REDIS_KEY_PREFIX`, and the Clerk authorization variables (`CLERK_ALLOWED_SUBJECTS`, `CLERK_ALLOWED_ORGANIZATION_IDS`, `CLERK_ALLOWED_ROLES`, `CLERK_REQUIRED_PERMISSIONS`) — documented in the README env-var table, `.env.example`, and `docs/VERCEL_DEPLOYMENT.md`.
- `express-rate-limit` (8.x) promoted to a direct dependency for the defense-in-depth Express limiter.
- `security_best_practices_report.md` — the full remediation report with per-finding evidence, mitigations, and the verification matrix (npm audit, Trivy, Gitleaks, Semgrep, Zizmor, Actionlint, live Redis integration).

### Changed

- `MCP_EVENT_TTL_SECONDS` default `3600` → `300`, shortening the window in which replay data lives at rest.
- `RATE_LIMIT_MAX_BUCKETS` now applies only in explicit memory mode.
- The Vercel guide, `.env.example`, and Dockerfile document the required `rediss://`, replay encryption key, and explicit rate-limit topology for production.

## [0.5.0] - 2026-07-14

### Added

- Type-check the test suite in local and hosted CI, align Node type definitions with the Node 24 runtime, and pin the expected npm version through `packageManager`.
- Add stateless `GET /mcp` redelivery from `Last-Event-ID`, including detached completion when a client disconnects before an in-flight POST result is ready.
- Add `rotate_api_key` and five Secret Reference CRUD tools, plus documented-response fixtures, contracts, and a safe disposable live-fixture recorder.

### Changed

- Upgrade to node-redis 6.1 and TypeScript 7.0 while preserving the Redis event store's RESP2, timeout, and keepalive behavior.
- Keep the stateless event store opt-in (`off` by default); `memory` enables single-instance replay and `redis` enables cross-instance replay.
- Require integer `current_page` and `page_size` values across all paginated tools.

### Security

- Pin the MCP Registry publisher to v1.7.9 and verify its official SHA-256 checksum before executing it in the OIDC-enabled release job.
- Harden unauthenticated loopback Host validation for IPv4 and bracketed IPv6, including rejection of malformed IPv6 authority suffixes.
- Use opaque replay cursors and per-stream memory/Redis leases so cursors cannot be guessed and concurrent replay connections cannot duplicate delivery.

### Fixed

- Run release CI and registry publishing against the requested tag during manual/automatic dispatches instead of implicitly checking out `main`.
- Normalize trailing slashes in `PORTKEY_BASE_URL`, strictly validate integer environment settings, and apply the configured graceful-shutdown timeout consistently.
- Accept post-initialization MCP requests without a protocol header by using negotiated/backwards-compatible behavior, while continuing to reject unsupported or mismatched versions.
- Return controlled JSON for malformed request bodies instead of Express's default HTML error response.
- Restore the missing 0.4.1 changelog boundary and clearly label the June audit and completed roadmap as historical snapshots.

## [0.4.2] - 2026-07-02

### Fixed

- `migrate_prompt`'s 0.4.1 description enumerated only two of the three `action` return values; the common re-run case returns `unchanged` (prompt found, content identical, no new version created). The description now covers all three outcomes plus the `message` field.
- The LobeHub manifest generator inherited the caller's environment, so a stray `PORTKEY_TOOL_DOMAINS`/`MCP_TOOL_DOMAINS` export made it silently write a truncated manifest (reproduced: 34 of 150 tools). It now strips both variables, refuses to write fewer tools than the manifest already has, and carries each tool's `annotations` through to the manifest (previously dropped).
- Pin the actionlint bootstrap script in CI to a commit SHA — the tag-based raw URL was the one remaining mutable reference in the hardened workflows.
- Correct two claims in the 0.4.1 changelog entry (mirrored to its GitHub Release): the six tools carry the first _hand-authored_ annotations, not the first annotations, and the manifest drift was 29 tool entries, not 34.

## [0.4.1] - 2026-07-02

### Changed

- Rewrite the six lowest-scoring tool descriptions (Glama TDQS): `update_config`, `update_integration`, `create_integration`, `update_mcp_integration_capabilities`, `update_mcp_integration_workspaces`, and `migrate_prompt` now disclose side effects and reversibility, name sibling tools and where to source parameter values, and enumerate return fields. These six are also the first tools to carry explicit hand-authored MCP annotations (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`), overriding the operation-type-inferred annotations every tool has carried since 0.2.0.

### Fixed

- The LobeHub manifest (`lhm.plugin.json`) had drifted from the server: 29 tool entries were out of date — the six rewritten descriptions plus 0.4.0's pagination schema changes, including a `list_guardrails` schema still advertising a `page_size` maximum of 1000 that the server rejects at 100. The tools array is regenerated from the live server over MCP `tools/list` (new `scripts/generate-lobehub-tools.mjs`, wired into `publish:lobehub` so it can't drift again), which also picks up the Enterprise-gating notes the server appends at registration.
- `glama.json` maintainers listed the GitHub org instead of a username, which Glama's claim flow can't match; restored `scttbnsn` so the org-hosted server page can be claimed.

## [0.4.0] - 2026-07-02

Maintenance release: dependency security patches, a Docker base-image CVE fix, and CI/repo hardening. Two breaking changes: the minimum Node.js version rises to 24, and `page_size` caps tighten on three list tools (callers passing values above 100 are now rejected at input validation). No other Portkey Admin API surface changes.

### Security

- Update transitive `hono` to 4.12.27, closing five published advisories including GHSA-88fw-hqm2-52qc (CORS credential-reflection, CVSS 7.1). Bump `tsx` to 4.22.5 so its nested `esbuild` clears GHSA-g7r4-m6w7-qqqr. `npm audit`: 0 vulnerabilities.
- Bump the Docker base image from `node:24.12-alpine` to `node:24.18-alpine`, picking up the Node 24.17.0 LTS security release (CVE-2026-48618 TLS wildcard-hostname bypass, CVE-2026-48933 WebCrypto DoS).
- Add `.dockerignore` so `.env`, `.git`, and local credentials never enter the Docker build context.
- Harden CI: workflow-level least-privilege `permissions` block, the optional staging secret scoped to the single smoke step that uses it, and `actions/checkout`/`actions/setup-node` pinned to release commit SHAs (checkout moves v6 → v7).
- Harden the release pipeline to zizmor-clean: job-scoped permissions replace the workflow-level `contents: write`, checkouts stop persisting git credentials where jobs run dependency scripts, npm caching is off in the publish jobs, and the CI gate receives its one secret explicitly instead of `secrets: inherit`. CI gains an `actionlint` workflow-lint job, PR dependency review, and per-branch concurrency; CodeQL default setup is enabled on the repo.

### Added

- LobeHub marketplace support: `lhm.plugin.json` manifest, a `publish:lobehub` npm script, and a documented publish flow in `docs/RELEASE.md`; the README badge switched to the themed `mcp-full` LobeHub badge.
- Prerelease versions (any `-` tag, e.g. `0.5.0-rc.1`) now publish to the `rc` npm dist-tag instead of `latest`.

### Changed

- **Minimum Node.js version is now 24** (`engines.node: ">=24"`). Node 20 reached end of life on 2026-04-30; the build target, CI, and the Docker image already ran Node 24.
- **Breaking:** cap `page_size` at 100 on `list_workspaces` and `get_user_stats`, and align `list_guardrails` down from 1000 to 100, matching every other list tool. Requests with larger values are rejected by input validation instead of forwarded.
- Correct the `update_config` description — all routing/cache/retry fields are editable, not just name/status — and point `update_integration` at its `update_integration_models`/`update_integration_workspaces` siblings.
- Adopt the shared CodesWhat Renovate preset for dependency automation; refresh all in-range dependencies (helmet 8.2.0, jose 6.2.3, zod 4.4.3, typescript 6.0.3, biome 2.5.2 with config migration, knip 6.24.0, esbuild 0.28.1).
- README: animated 3D header icon; drop the typing-SVG banner.

### Fixed

- README's Docker HTTP example never set `MCP_TRANSPORT=http`, so as documented it silently started the stdio server instead of the HTTP server it was configuring.
- Repair `npm run test:http` (`scripts/test-mcp-http.sh`): send the required `MCP-Protocol-Version` header after initialize, default to `localhost` (default host validation rejects `127.0.0.1`), and stop false-positiving on the `error` property inside tool `outputSchema`s.

## [0.3.8] - 2026-06-18

Marketplace validation release for LobeHub and other MCP catalogs. No Portkey Admin API surface changes.

### Added

- Register a built-in `plan_portkey_admin_workflow` MCP prompt so clients and catalogs can discover an invokable prompt; the prompt validates argument lengths, embeds the workflow guide as an MCP resource, and reminds clients to treat user task text as lower-priority context.
- Register a static `portkey-admin://docs/workflow-guide` MCP resource with safe usage guidance and assistant-priority annotations for discovery-first Portkey Admin workflows.
- Add MCP e2e coverage for prompt/resource capabilities, listing, prompt rendering, resource reading, and no-key catalog inspection.

### Changed

- Allow the shared MCP service factory to initialize without `PORTKEY_API_KEY` so marketplaces can inspect server capabilities before users provide secrets. Direct `PortkeyService` construction and actual Admin API calls still require real credentials.
- GitHub Releases now use the matching `CHANGELOG.md` version section as the release body (with the auto-generated PR list appended), instead of auto-generated notes alone.

### Fixed

- Use LobeHub's lowercase `codeswhat-portkey-admin-mcp` badge slug so owner-claim scans match the marketplace page exactly.

## [0.3.7] - 2026-06-11

Security hardening, pagination params, compact tool responses, and a major test-coverage expansion from a four-domain code review. Tool-param additions are additive; no breaking API surface changes.

### Security

- Sanitize the caller-supplied `MCP-Protocol-Version` header before echoing it in HTTP error responses — truncated to 64 chars and restricted to `[A-Za-z0-9._-]`, closing an unvalidated-input reflection path.
- Remove Redis configuration details from the unauthenticated `/auth/info` response to reduce infrastructure fingerprinting.
- Send `Strict-Transport-Security` only when TLS is enabled, instead of emitting HSTS on plain-HTTP responses.
- Emit a startup warning when `ALLOWED_ORIGINS=*` is combined with `MCP_AUTH_MODE=none` — wildcard CORS with no auth gate is a dangerous misconfiguration, now surfaced at boot rather than silently permitted.
- Hash service-cache map keys with SHA-256 so plaintext API keys are never used as in-process cache identifiers.
- Route health checks through `BaseService` so they receive the same SSRF URL validation and structured error parsing as every other upstream call (previously a bespoke fetch path bypassed both).
- `create_api_key` description now warns that the key secret is returned exactly once and will appear in MCP transcripts and LLM context — store it securely immediately.

### Added

- **Pagination params on six list tools** — `list_virtual_keys`, `list_configs`, `list_all_users`, `list_user_invites`, `list_mcp_server_capabilities`, and `list_mcp_server_user_access` now accept optional `current_page`/`page_size` inputs, forwarded to the Portkey Admin API; the two MCP-server lists also surface `has_more` so truncated results are no longer indistinguishable from complete ones.
- **Cross-field validation for `create_api_key`** — the workspace key type now requires `workspace_id` at the Zod schema layer instead of failing inside the handler.
- **140 new tests** across 5 new test files: unit coverage for 13 previously untested tool modules, Clerk JWT auth mode, `DELETE /mcp` and SSE `GET /mcp` session endpoints, abort/timeout and upstream-error propagation paths, query-string and pagination edge cases, and contract schemas with live-recorded fixtures for workspaces and users. Total suite: 269 tests (253 unit/integration + 16 e2e).

### Changed

- **Compact JSON tool responses** (~157 call sites) — tool responses no longer pretty-print with 2-space indent, reducing response token usage on every tool call.
- **Lazy Redis import** — the `redis` client module now loads only when the Redis event store is actually constructed, trimming cold-start weight when the event store is `off` or `memory`.
- **`create_integration`/`update_integration` preserve empty strings** — explicitly provided empty-string values (e.g. `custom_host`) are now sent to the API instead of being silently dropped by truthiness checks.
- **`migrate_prompt`/`promote_prompt`** internal prompt lookups now request a small page instead of a full listing.
- **`PORTKEY_BASE_URL` validated once** per service container instead of once per domain service, so misconfiguration fails fast with a single clear error.
- **HTTP transport repositioned as proof of concept** — README and the Vercel guide now state there is no hosted version and stdio is the supported transport.

## [0.3.6] - 2026-06-05

Corrects the MCP Registry namespace case. No tool schema or API surface changes.

### Fixed

- Publish under `io.github.CodesWhat/portkey-admin-mcp`, matching the exact GitHub organization login case, instead of the lowercased `io.github.codeswhat` shipped in 0.3.5 — the registry's namespace authorization is case-sensitive and rejected the lowercase form with `403`. `package.json` `mcpName` and `server.json` `name` updated to match; the npm package name (`portkey-admin-mcp`) is unchanged.

## [0.3.5] - 2026-06-05

Moved the project to the **CodesWhat** organization following the `s-b-e-n-s-o-n` → `scttbnsn` GitHub handle rename, consolidating it alongside the other CodesWhat open-source projects. No tool schema or API surface changes.

### Changed

- Repo moved to `github.com/CodesWhat/portkey-admin-mcp`; MCP Registry namespace migrated from `io.github.s-b-e-n-s-o-n/portkey-admin-mcp` to `io.github.codeswhat/portkey-admin-mcp` (`server.json` `name`, `package.json` `mcpName`, repository/homepage/bugs URLs). The old handle's registry namespace can no longer be verified, so it is retired.
- The npm package name (`portkey-admin-mcp`) is unchanged — existing `npx portkey-admin-mcp` installs keep working — and the package now lives under the `codeswhat` npm org.

## [0.3.4] - 2026-06-05

Follow-up hardening release clearing the remaining low/medium items from the v0.3.3 audit (`docs/audit-2026-06.md`). No tool schema or API surface changes.

### Security

- Redact outbound request debug logs: log query-param _keys_ only, never the composed URL, so identifiers in query values cannot leak into logs.
- Validate Redis event-store stream/event ids against `^[\w-]{1,128}$` before key construction, preventing key injection via a malformed `Last-Event-ID` header. Unknown/malformed ids resolve to "not found" instead of erroring.

### Changed

- Gate the release workflow on the full CI suite: `release.yml` now calls `ci.yml` (made reusable via `workflow_call`) and both the GitHub Release and MCP Registry publish jobs `need` it, so a broken tag can never ship.

### Added

- `tests/fixtures/manifest.json` records fixture provenance (`recordedAt`, source, list); `record:fixtures` now stamps it on every re-record, and the contract suite asserts it stays in sync with `tests/fixtures/responses/`.

## [0.3.3] - 2026-06-04

Maintenance and security release following the Palo Alto Networks acquisition of Portkey (completed 2026-05-29). The Portkey Admin API remains live and unchanged; this release hardens the HTTP transport, patches transitive CVEs, and marks the project as maintenance-only. No tool schema or API surface changes.

### Security

- Wire `Host`-header validation into the HTTP transport for `MCP_AUTH_MODE=none` deployments, closing a DNS-rebinding gap where the existing `isAllowedHost` check was defined but never called. Authenticated (`bearer`/`clerk`) modes are unaffected.
- Harden `PORTKEY_BASE_URL` validation against SSRF: loopback, private (RFC-1918), CGNAT, and link-local hosts (including cloud metadata `169.254.169.254`) are now rejected by default. Set `PORTKEY_ALLOW_PRIVATE_BASE_URL=true` to allow a self-hosted gateway on a private address. Internal DNS names remain allowed.
- Patch transitive advisories via lockfile refresh (`fast-uri`, `hono`, `qs`, `ip-address`/`express-rate-limit`).

### Fixed

- Return HTTP `404` (not `400`) for requests against an unknown MCP session id, per the MCP spec, so clients re-initialize correctly.
- Correct tool annotations for `run_prompt_completion` and `test_mcp_server`: these are side-effecting and no longer carry `readOnlyHint: true`.

### Changed

- The project is now in **maintenance mode** (security/dependency patches only) pending Palo Alto's post-acquisition Admin API roadmap. Added a status notice to the README and a full assessment under `docs/audit-2026-06.md`.
- Documented the previously-undocumented `PORTKEY_BASE_URL` environment variable and the new `PORTKEY_ALLOW_PRIVATE_BASE_URL` opt-out.
- Corrected the `ROADMAP.md` tool count (151 → 150, arithmetic fix) and marked the roadmap as maintenance-mode.

## [0.3.2] - 2026-04-16

Follow-up description-quality pass targeting the 13 tools that Glama's TDQS rubric left in the B-tier band. Adds a reproducible scoring harness under `docs/glama-score/` and `scripts/glama-score/` so future audits are one command. No behavior, schema, or API surface changes.

### Changed

- Tightened 13 tool descriptions to A-tier TDQS (≥3.5): `cancel_log_export`, `create_config`, `get_guardrail`, `update_guardrail`, `list_prompt_partials`, `publish_partial`, `publish_prompt`, `resend_user_invite`, `update_api_key`, `update_integration_workspaces`, `update_prompt_label`, `update_usage_limit`, `update_workspace`. Each gains one named-sibling disambiguation clause (`unlike X which Y`) plus one behavioral clause covering immediacy, scope, or immutability.
- Rubric-based scoring of all 150 current descriptions against the reverse-engineered Glama TDQS rubric puts the server at mean 3.81, 150/150 at A-tier (up from baseline mean 3.14 at v1.0.0 with 61 C-tier tools).

### Added

- `docs/glama-score/` — audit artifacts: the v1.0.0 Glama scan (`scores.json`, `scores.csv`), per-dimension justifications bucketed by score, the rewrite plan with per-tool checklist, and the post-fix re-score (`current-scores.json`, `diff.json`).
- `scripts/glama-score/` — reproducible audit tooling: `extract-current.mjs` pulls every `(name, description)` pair from `src/tools/*.tools.ts`, `score-tools.mjs` re-scores via the Anthropic Messages API with the rubric prompt-cached, and `diff-scores.mjs` emits the baseline-vs-current delta.

## [0.3.1] - 2026-04-16

Maintenance release. Description-quality pass across every MCP tool and a routine patch-level dependency refresh. No behavior, schema, or API surface changes.

### Changed

- All 150 tool descriptions rewritten to lead with returned scope (named fields/shapes), clarify workflow boundaries, and link sibling tools — total description payload shrinks ~14% while becoming more useful to LLM callers on every session start.
- `create_prompt`, `get_prompt`, and `update_prompt` retain a one-line hint pointing callers at the structured `messages` alias while documenting the legacy JSON-encoded `string` multi-message format.
- `create_api_key` ("the secret is only returned once"), `delete_api_key` ("cannot be undone"), and `insert_log` (failure mode for unmatched `request_provider`) sharpened for safety-critical wording.
- Voice/casing normalized across analytics tools (`Get X` rather than mixed `Return X`/`Returns X`) and MCP tools (lowercase `id` rather than mixed `ID`/`id`).

### Added

- Three description-quality test blocks in `tests/unit.test.ts` enforcing: workflow/scope/sibling guidance for weak tool families, A-rated/infra tool standards, and a high-risk sweep over `delete_*` / `create_api_key` / `create_virtual_key` / `run_prompt_completion` / `insert_log` requiring irreversibility, access, billable, or failure semantics in the description. Test count 101 → 102.
- Shared `before()` setup in the description-quality suite to register all tools once with a `descriptionFor()` helper, replacing per-test `registerAllTools` rebuilds.

### Dependencies

- `@biomejs/biome` 2.4.10 → 2.4.12
- `@types/node` 25.5.2 → 25.6.0
- `dotenv` 17.4.1 → 17.4.2
- `knip` 6.3.0 → 6.4.1
- `lefthook` 2.1.5 → 2.1.6
- `redis` 5.11.0 → 5.12.1
- 0 vulnerabilities; full `npm run ci` (lint + knip + typecheck + 102 unit tests + build + 16 e2e tests + readme tool verification) green.

## [0.3.0] - 2026-04-14

Tool surface refinement release. Cleans up a phantom endpoint, adds structured input aliases for LLM ergonomics, enables stdio/HTTP tool domain subsetting, and flags the 28 tools that are Enterprise-gated so clients know up front.

### Added

- **`PORTKEY_TOOL_DOMAINS`** environment variable — stdio and HTTP clients can now expose only a focused subset of tools (e.g. `prompts,analytics`) instead of all 150. Validated against `TOOL_DOMAIN_NAMES` on startup with a clear error listing valid domains. Complements the pre-existing HTTP-only `?tools=` query parameter.
- **Structured input aliases** for prompt creation/update/migration — `create_prompt`, `update_prompt`, and `migrate_prompt` now accept a first-class `messages` array (system/user/assistant with typed content blocks) alongside the legacy JSON-encoded `string`. The server serializes `messages` into the legacy format before calling Portkey, so both forms keep working.
- **Structured filter aliases** on every analytics tool — `status_codes[]`, `virtual_key_slugs[]`, `config_slugs[]`, `trace_ids[]`, `span_ids[]`, `provider_models[]`, `metadata_filter{}`, and array-aware `api_key_ids[]`. LLM callers can now pass native arrays/objects; the server normalizes to Portkey's legacy comma-separated query params.
- **Enterprise-gated annotation** on the 28 tools that require Portkey Enterprise plan scopes — 20 analytics tools, `list_audit_logs`, 3 org-level integration reads, and 4 org-level user reads now carry an `Enterprise-gated. Returns 403 on non-Enterprise Portkey plans.` suffix in their descriptions. Verified against the Portkey dashboard — these scope groups are not offered to workspace plans.
- Glama MCP server registry card badge in README and `glama.json` ownership manifest.

### Removed

- **BREAKING**: `get_trace` tool removed. Portkey's Admin API does not expose `GET /logs/{id}` — the endpoint returns `405 Method Not Allowed` for every valid-looking id and is absent from the official Portkey SDK. Single-trace retrieval is not a supported operation; use `create_log_export` with a `trace_id` filter to export the data you need. This drops tool count from 151 → 150.

### Changed

- All destructive-op descriptions (`delete_*`, `remove_*`, `reset_*`) tightened for Glama TDQS scoring — each now documents cascade effects and a safety/audit step, matching the pattern of the already-strong `delete_virtual_key` / `delete_api_key` descriptions. Bumps min-TDQS on destructive tools and lifts the overall description quality score.
- All 150 tool descriptions pass through a quality review for the Glama TDQS rubric — purpose clarity, usage guidelines, behavioral transparency, parameter semantics.
- `src/services/tracing.service.ts` no longer exports `Trace`, `TraceSpan`, or `GetTraceResponse` types (removed with `get_trace`).
- README `API Key Scopes` section rewritten to call out Enterprise gating explicitly, list every affected tool, and note that workspace service keys with Select All cover the non-Enterprise surface.
- SECURITY.md advisory URL updated to the personal-repo location.

### Fixed

- `get_trace` was previously documented and registered but had never worked against the real Portkey API. Removing it eliminates a silent failure path for LLM clients that would otherwise hit a 405.

## [0.2.0] - 2026-04-08

Major hardening release. Fixes critical MCP spec compliance issues, adds tool annotations and structured responses, and significantly improves security defaults.

### Added

- **MCP tool annotations** on all 151 tools — `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` inferred from tool operation type
- **`outputSchema`** on all tools via `registerTool()` — consistent `{ok, data}` / `{ok, error}` envelope for predictable LLM parsing
- **Server instructions** — LLM guidance for tool selection ("Use list_\* tools for discovery…")
- **`MCP-Protocol-Version` header validation** — rejects post-init requests missing or mismatching the negotiated protocol version (spec 2025-06-18)
- **Per-request stateless MCP servers** — each stateless request creates a fresh `McpServer` + transport, preventing cross-client data leaks (GHSA-345p-7cg4-v4c7)
- **Dynamic tool loading** via `?tools=prompts,analytics` query parameter — register only relevant tool domains per session to reduce token bloat
- **Session capacity management** — `MCP_MAX_SESSIONS` config (default 100) with `tryReserve()`/`releaseReservation()` to prevent overcommit during concurrent initializations
- **`MCP_PUBLIC_BASE_URL`** — explicit public URL for `/auth/info` and status page, avoiding Host header trust
- **`MCP_ALLOW_UNAUTHENTICATED_HTTP`** — explicit opt-in for unauthenticated HTTP debugging (auth enforcement blocks `MCP_AUTH_MODE=none` by default)
- **`RATE_LIMIT_MAX_BUCKETS`** — caps in-memory rate-limit buckets (default 10,000) with overflow sharing to bound memory
- **Helmet** middleware for automatic HTTP security headers (CSP, HSTS, X-Content-Type-Options, etc.)
- **Curated tool responses** — list results include pagination metadata (`total`, `has_more`, `next_offset`), analytics include `point_count`, prompt versions formatted compactly
- **Global tool error wrapper** — unhandled exceptions in tool callbacks return `isError: true` instead of crashing the MCP protocol
- **HTTP server integration tests** — protocol version, session capacity, tool domain filtering, HSTS, auth rejection
- **108 tests total** (93 unit + 15 E2E), up from ~40

### Fixed

- **`z.union()` in `ToolChoiceSchema` silently produced empty schema** — replaced with flat `z.object()` + discriminator field (SDK bug #1643)
- **Bearer token timing-safe comparison leaked token length** — now compares fixed-length SHA-256 digests
- **Rate limiter used raw `X-Forwarded-For` instead of `req.ip`** — trivially spoofable; now respects Express `trust proxy` setting
- **`ALLOWED_ORIGINS` re-parsed on every request** — now cached at module load
- **Default HTTP bind address was `0.0.0.0`** — changed to `127.0.0.1` to prevent accidental network exposure
- **Config JSON responses returned raw strings** — `getConfig()` and `updateConfig()` now parse `config` field into typed objects
- **`getPromptVersion()` returned `Record<string, unknown>`** — now typed as `RawGetPromptResponse`
- **CI badge pointed to wrong GitHub org** (SYPartners → scttbnsn)
- **Hardcoded `app`/`env` enums in prompt tools** — replaced with `z.string()` to allow arbitrary identifiers

### Changed

- **Default HTTP host**: `0.0.0.0` → `127.0.0.1` (set `MCP_HOST=0.0.0.0` explicitly for Docker/reverse proxy)
- **Service facade**: `PortkeyService` no longer delegates 400+ methods — domain services are now public readonly properties (`service.users`, `service.analytics`, etc.)
- **`BaseService`**: consolidated 4 HTTP methods into single `executeRequest()` with shared logging/error handling
- **HTTP app architecture**: extracted from `server.ts` into `lib/http-app.ts` for testability and reuse (Vercel, standalone, tests)
- **`InMemoryEventStore`**: throttled cleanup (every 30s instead of every write), per-event expiry checks, proper stream-index removal
- **`RedisEventStore`**: batched replay reads into single pipeline
- **Analytics tool responses**: shared formatting helpers hoisted to module level, all responses include `point_count`
- All dependencies updated to latest (zod v4, express v5, MCP SDK v1.29+)
- Removed dependabot config (replaced with manual dep management)
- Added lefthook for pre-commit lint and pre-push checks
- Added knip for unused code detection

## [0.1.0] - 2026-03-28

First stable release. Graduates from beta with 151 tools covering ~98% of the Portkey Admin API surface.

### Added

- **MCP Integrations** (10 tools) — Full CRUD + metadata, capabilities, workspace access management for Portkey MCP integrations
- **MCP Servers** (10 tools) — Full CRUD + connectivity testing, capabilities, user access management for MCP servers
- **Analytics: 8 new graph endpoints** — error stacks, error status codes, user requests, rescued requests, feedback (4 variants)
- **Analytics: 3 group endpoints** — analytics grouped by user, model, or metadata key with pagination
- **Prompt version management** (2 tools) — `get_prompt_version` and `update_prompt_version` for individual version operations (e.g., assigning labels)
- **Usage limit entities** (2 tools) — `list_usage_limit_entities` and `reset_usage_limit_entity` for entity-level usage tracking
- **API key `expires_at` in update** — `update_api_key` now supports setting or clearing expiration dates
- `.github/CODEOWNERS` for default code ownership
- `.github/dependabot.yml` for automated weekly dependency updates (npm + GitHub Actions)
- Contract test for `GetPromptResponseSchema` with omitted `versions` field

### Fixed

- **7 CVEs patched** — undici, hono, path-to-regexp, express-rate-limit, @hono/node-server, ajv, qs (5 high, 1 moderate, 1 low)
- **`GetPromptResponseSchema.versions` too strict** — now optional with `[]` default, matching runtime API behavior
- **`create_mcp_integration` silent failure** — now returns `isError` when `auth_type=headers` without `custom_headers`
- **`update_prompt_version` allows no-op** — now rejects calls with undefined `label_id` (must pass explicit value or `null`)
- **Prompt `update_prompt` returns 400 when `string` field included** — Service now remaps `string` → `prompt_template` before sending to API
- **Partial `update_prompt_partial` silently drops `description`** — Service now remaps `description` → `version_description`
- **`list_prompt_partials` crashes with `.map is not a function`** — API returns wrapped response, service now unwraps
- **`list_partial_versions`, `list_prompt_versions`** — Same wrapped response fix
- **Guardrails `onFail` type mismatch** — Aligned TypeScript interface with Zod schema (`on_fail_action`)
- Sanitized real org/workspace/user UUIDs in test fixtures with synthetic values
- Deleted unused `virtual-keys-get.json` test fixture

### Changed

- Tool count: 116 → 151
- ENDPOINTS.md totals updated from 140+/107+ to 151/131
- Prompt tool descriptions clarified for multi-message JSON array format

## [0.1.0-beta.4] - 2026-03-28

### Changed

- Pointed package URLs to personal repo for npm publishing
- README badge centering and footer improvements

## [0.1.0-beta.3] - 2026-03-02

### Added

- Initial public release with 116 tools
- Stdio and HTTP transports
- Clerk JWT and bearer token authentication
- Redis event store for stateless mode
- Vercel deployment support
- Contract tests, E2E tests, security tests

[Unreleased]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.18.0...HEAD
[0.18.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.17.3...v0.18.0
[0.17.3]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.17.2...v0.17.3
[0.17.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.17.1...v0.17.2
[0.17.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.18...v0.17.0
[0.17.0-rc.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.17.0-rc.1...v0.17.0-rc.2
[0.17.0-rc.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.18...v0.17.0-rc.1
[0.16.18]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.17...v0.16.18
[0.16.17]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.16...v0.16.17
[0.16.16]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.15...v0.16.16
[0.16.15]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.14...v0.16.15
[0.16.14]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.13...v0.16.14
[0.16.13]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.12...v0.16.13
[0.16.12]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.11...v0.16.12
[0.16.11]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.10...v0.16.11
[0.16.10]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.9...v0.16.10
[0.16.9]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.8...v0.16.9
[0.16.8]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.7...v0.16.8
[0.16.7]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.6...v0.16.7
[0.16.6]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.5...v0.16.6
[0.16.5]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.4...v0.16.5
[0.16.4]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.3...v0.16.4
[0.16.3]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.2...v0.16.3
[0.16.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.1...v0.16.2
[0.16.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.15.2...v0.16.0
[0.15.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.15.1...v0.15.2
[0.15.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.14.1...v0.15.0
[0.14.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.12.2...v0.13.0
[0.12.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.12.1...v0.12.2
[0.12.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.6...v0.12.0
[0.11.6]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.5...v0.11.6
[0.11.5]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.4...v0.11.5
[0.11.4]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.3...v0.11.4
[0.11.3]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.2...v0.11.3
[0.11.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.10.1...v0.11.0
[0.10.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.6.3...v0.7.0
[0.6.3]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.8...v0.4.0
[0.3.8]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.7...v0.3.8
[0.3.7]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.1.0-beta.4...v0.1.0
[0.1.0-beta.4]: https://github.com/CodesWhat/portkey-admin-mcp/compare/v0.1.0-beta.3...v0.1.0-beta.4
[0.1.0-beta.3]: https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.1.0-beta.3
