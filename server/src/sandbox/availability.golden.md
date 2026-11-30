# What `availability` decides

Written by availability.test.ts (UPDATE_GOLDEN=1). `yes`, or the code of the rule that refuses. A session here has
no repository; every other kind of work has one.

## Hosted, ChatGPT plan, OpenAI and Anthropic keys and plans

| session | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | yes |
| opencode | yes |
| codex | yes |

| quick | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | yes |
| opencode | yes |
| codex | yes |

| part | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | yes |
| opencode | yes |
| codex | yes |

| planner | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | yes |
| opencode | yes |
| codex | yes |

| setup | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | yes |
| opencode | yes |
| codex | yes |

## Hosted, ChatGPT plan only

| session | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | nothing_pays |
| opencode | nothing_pays |
| codex | nothing_pays |

| quick | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | nothing_pays |
| opencode | nothing_pays |
| codex | nothing_pays |

| part | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | nothing_pays |
| opencode | nothing_pays |
| codex | nothing_pays |

| planner | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | nothing_pays |
| opencode | nothing_pays |
| codex | nothing_pays |

| setup | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | nothing_pays |
| opencode | nothing_pays |
| codex | nothing_pays |

## Hosted without a relay for plans or keys, keys only

| session | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | no_relay |
| opencode | no_relay |
| codex | no_relay |

| quick | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | no_relay |
| opencode | no_relay |
| codex | no_relay |

| part | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | no_relay |
| opencode | no_relay |
| codex | no_relay |

| planner | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | no_relay |
| opencode | no_relay |
| codex | no_relay |

| setup | Hosted (e2b-open) |
| --- | --- |
| windlass | yes |
| claude | no_relay |
| opencode | no_relay |
| codex | no_relay |

## Machines: ready; runner started without Claude Code

| session | ready | no-claude |
| --- | --- | --- |
| windlass | yes | yes |
| claude | yes | machine_lacks_agent |
| opencode | yes | yes |
| codex | yes | yes |

| quick | ready | no-claude |
| --- | --- | --- |
| windlass | yes | yes |
| claude | yes | machine_lacks_agent |
| opencode | yes | yes |
| codex | yes | yes |

| part | ready | no-claude |
| --- | --- | --- |
| windlass | yes | yes |
| claude | yes | machine_lacks_agent |
| opencode | yes | yes |
| codex | yes | yes |

| planner | ready | no-claude |
| --- | --- | --- |
| windlass | yes | yes |
| claude | yes | machine_lacks_agent |
| opencode | yes | yes |
| codex | yes | yes |

| setup | ready | no-claude |
| --- | --- | --- |
| windlass | yes | yes |
| claude | yes | machine_lacks_agent |
| opencode | yes | yes |
| codex | yes | yes |

## Machines, agents signed out: nothing connected; keys; plans

| session | signed-out | signed-out-keys | signed-out-plans |
| --- | --- | --- | --- |
| windlass | yes | yes | yes |
| claude | yes | yes | yes |
| opencode | yes | yes | yes |
| codex | yes | yes | yes |

| quick | signed-out | signed-out-keys | signed-out-plans |
| --- | --- | --- | --- |
| windlass | yes | yes | yes |
| claude | nothing_pays | yes | yes |
| opencode | not_signed_in | yes | not_signed_in |
| codex | nothing_pays | yes | yes |

| part | signed-out | signed-out-keys | signed-out-plans |
| --- | --- | --- | --- |
| windlass | yes | yes | yes |
| claude | nothing_pays | yes | yes |
| opencode | not_signed_in | yes | not_signed_in |
| codex | nothing_pays | yes | yes |

| planner | signed-out | signed-out-keys | signed-out-plans |
| --- | --- | --- | --- |
| windlass | yes | yes | yes |
| claude | nothing_pays | yes | yes |
| opencode | not_signed_in | yes | not_signed_in |
| codex | nothing_pays | yes | yes |

| setup | signed-out | signed-out-keys | signed-out-plans |
| --- | --- | --- | --- |
| windlass | yes | yes | yes |
| claude | nothing_pays | yes | yes |
| opencode | not_signed_in | yes | not_signed_in |
| codex | nothing_pays | yes | yes |

## Machines: sign-in could not be checked; Codex signed in by a method the runner did not report

| session | sign-in-unknown | codex-method-unknown |
| --- | --- | --- |
| windlass | yes | yes |
| claude | yes | yes |
| opencode | yes | yes |
| codex | yes | yes |

| quick | sign-in-unknown | codex-method-unknown |
| --- | --- | --- |
| windlass | yes | yes |
| claude | sign_in_unknown | yes |
| opencode | sign_in_unknown | yes |
| codex | sign_in_unknown | sign_in_method |

| part | sign-in-unknown | codex-method-unknown |
| --- | --- | --- |
| windlass | yes | yes |
| claude | sign_in_unknown | yes |
| opencode | sign_in_unknown | yes |
| codex | sign_in_unknown | sign_in_method |

| planner | sign-in-unknown | codex-method-unknown |
| --- | --- | --- |
| windlass | yes | yes |
| claude | sign_in_unknown | yes |
| opencode | sign_in_unknown | yes |
| codex | sign_in_unknown | sign_in_method |

| setup | sign-in-unknown | codex-method-unknown |
| --- | --- | --- |
| windlass | yes | yes |
| claude | sign_in_unknown | yes |
| opencode | sign_in_unknown | yes |
| codex | sign_in_unknown | sign_in_method |

## Machines: no network; runner too old

| session | no-network | outdated |
| --- | --- | --- |
| windlass | yes | runner_outdated |
| claude | yes | runner_outdated |
| opencode | yes | runner_outdated |
| codex | yes | runner_outdated |

| quick | no-network | outdated |
| --- | --- | --- |
| windlass | no_network_for_repo | runner_outdated |
| claude | no_network_for_repo | runner_outdated |
| opencode | no_network_for_repo | runner_outdated |
| codex | no_network_for_repo | runner_outdated |

| part | no-network | outdated |
| --- | --- | --- |
| windlass | no_network_for_repo | runner_outdated |
| claude | no_network_for_repo | runner_outdated |
| opencode | no_network_for_repo | runner_outdated |
| codex | no_network_for_repo | runner_outdated |

| planner | no-network | outdated |
| --- | --- | --- |
| windlass | no_network_for_repo | runner_outdated |
| claude | no_network_for_repo | runner_outdated |
| opencode | no_network_for_repo | runner_outdated |
| codex | no_network_for_repo | runner_outdated |

| setup | no-network | outdated |
| --- | --- | --- |
| windlass | no_network_for_repo | runner_outdated |
| claude | no_network_for_repo | runner_outdated |
| opencode | no_network_for_repo | runner_outdated |
| codex | no_network_for_repo | runner_outdated |

## Notes on what is allowed

| agent | work | place | notes |
| --- | --- | --- | --- |
| windlass | session | Hosted | none |
| windlass | session | machine | none |
| windlass | quick | Hosted | none |
| windlass | quick | machine | none |
| windlass | part | Hosted | none |
| windlass | part | machine | none |
| claude | session | Hosted | publish_asks_every_time, own_mcp_servers_not_passed |
| claude | session | machine | publish_asks_every_time, own_mcp_servers_not_passed |
| claude | quick | Hosted | works_without_asking, no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| claude | quick | machine | works_without_asking, no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| claude | part | Hosted | works_without_asking (confirm), no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| claude | part | machine | works_without_asking (confirm), no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| opencode | session | Hosted | publish_asks_every_time, own_mcp_servers_unasked_only |
| opencode | session | machine | publish_asks_every_time, own_mcp_servers_unasked_only |
| opencode | quick | Hosted | works_without_asking, no_screenshots, publish_asks_every_time, own_mcp_servers_unasked_only |
| opencode | quick | machine | works_without_asking, no_screenshots, publish_asks_every_time, own_mcp_servers_unasked_only |
| opencode | part | Hosted | works_without_asking (confirm), no_screenshots, publish_asks_every_time, own_mcp_servers_unasked_only |
| opencode | part | machine | works_without_asking (confirm), no_screenshots, publish_asks_every_time, own_mcp_servers_unasked_only |
| codex | session | Hosted | publish_asks_every_time, own_mcp_servers_not_passed |
| codex | session | machine | publish_asks_every_time, own_mcp_servers_not_passed |
| codex | quick | Hosted | works_without_asking, no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| codex | quick | machine | works_without_asking, no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| codex | part | Hosted | works_without_asking (confirm), no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
| codex | part | machine | works_without_asking (confirm), no_screenshots, publish_asks_every_time, own_mcp_servers_not_passed |
