## The rule that holds everywhere

Your ChatGPT sign-in is never in a sandbox. The platform keeps it. For a Windlass turn using your ChatGPT plan, the sandbox gets a file for that turn. The file holds only a placeholder for the turn, and the access token stays in a [relay](#the-model-relay) where the agent cannot read it. A demo turn receives neither.

The same holds for your other credentials. A key saved on **Connections** never reaches a sandbox: the platform's relay adds it to each model request. A plan's token (a Claude plan's, or a ChatGPT access token for Codex) goes only to a relay for one turn, never to the agent.

### The model relay

Windlass's model requests always go through a relay, so the sandbox never holds the access token at all, here and on your machines. Windlass gets the relay's address and a placeholder in its token file. The placeholder is good only for this turn's model requests through the relay. The relay checks it on every request and sends the request on to OpenAI with your real token. Commands, approved MCP servers and anything left running from setup can read only the placeholder.

- **Docker, here or on your machine.** The placeholder works only on the session's own `127.0.0.1:17893`. A helper in the session's network namespace takes it to the relay. Taken anywhere else, it is of no use. Here, the platform's relay asks for your plan's current token at every request.
- **E2B and Daytona.** The relay runs inside the microVM or VM, as another user than the agent's: the agent cannot read its memory or what it was handed. Your plan's requests leave from the microVM's own address. The placeholder works only on that relay's loopback port, only while its turn runs, and only for the agent's own model requests. A fresh token is handed to the relay before the old one expires.

Hosted runs on your ChatGPT plan are enabled per account by the operator. Where they are not, a hosted Windlass turn on a ChatGPT model is refused with "Your ChatGPT plan isn't enabled for hosted runs on this account"; models of a Settings key and your machines still work.

When the turn ends, the relay forgets the token, stops the turn's requests still running, and the placeholder stops working. Anything in the sandbox can still make model requests on your plan through the relay while a turn runs, within the limits: 8 requests at once per session, with up to 32 more waiting, and 16 at once per hosted user. On a machine the relay allows 24 at once across sessions. These limits bound how many requests run at once, not how much of your plan they use.

If the relay cannot be started, the turn fails. The platform never falls back to putting the token in the sandbox. If the relay refuses a turn's placeholder (the turn ended, or the relay restarted), the turn fails with "send the prompt again". Your sign-in is untouched.

## Signing out on all devices

In **Settings**, choose **Sign out everywhere** to end all browser sign-ins for your account. Leave **Also revoke all API tokens and webhooks, and pause every schedule** checked to disable every API token and webhook and pause every schedule, including any created by someone with access to your browser sign-in. Clearing it keeps them working. Before you resume a schedule, check its text. Running agents and paired machines keep working. On the **Machines** page, review your pairings and [remove any unfamiliar machines](/docs/machines#remove-a-machine).

## Where sandboxes run

- **On this platform.** The platform makes and controls the sandbox. A platform runs its sandboxes on one provider: Docker, E2B microVMs or Daytona VMs. The **where** menu says in one line what a sandbox there reaches, and a session's side panel says more under **How it's isolated**.
- **On one of your machines.** The runner makes a Docker container there. The platform does not control the machine. See [On your machine](#on-your-machine).

## What every Docker sandbox gets

Every Docker sandbox, on the platform or on a machine, is a container with:

- a non-root user, `agent`;
- no Linux capabilities, and no way to gain privileges (`no-new-privileges`);
- a memory limit with no extra swap (1536 MiB on hosted Docker, sized by slot on a machine);
- a process limit (512 on hosted Docker, sized by slot on a machine);
- a CPU cap and a small CPU share;
- network access according to the platform or machine policy.

On a machine, the runner uses only the images pinned in its own build. The platform cannot name another image.

## Commands run directly in the sandbox

Every agent's commands run directly in its sandbox: nothing inside the container or microVM confines them again. What holds them is the sandbox itself, with its network policy. In Windlass's **Ask** mode you are asked before a command; an approved command runs the same way.

The Docker profile is `docker-hardened`: a container under Docker's default seccomp and AppArmor profiles, with a data directory of the session's own. Commands have the container's network policy. They can read the turn's token file, which holds only the model relay's placeholder.

- **Network for commands:** follows the container's network policy.
- **The access token:** never in the container. Commands read only the relay's placeholder.
- **Setup:** cannot read the token. Setup ends before handoff.
- **Approved local MCP servers:** can read only the placeholder, during the turn.
- **Your ChatGPT sign-in:** never in the container.
- **Windlass modes:** Ask and Full.

See [Secrets](#secrets) for what a command can read of a saved secret.

## E2B sandboxes

On a platform that runs on E2B, each sandbox is a microVM of its own, hosted by E2B, where commands run as a non-root user. There is no sandbox inside the microVM: commands follow the microVM's network policy, can write outside the workspace and can read the turn's token file, which holds a placeholder when the model relay is in use.

E2B never lets a sandbox reach private or link-local addresses on its side. The platform's operator can limit the microVMs' network further, for the whole platform. E2B enforces the limit outside the microVM, so nothing inside it can lift it, and it applies to everything there: the agent's commands, a setup command, MCP servers, and the platform's own clone, push and model calls.

| Network | What the microVM can reach |
| --- | --- |
| Open | Any public host. This is the default. |
| Restricted | Only the model API, GitHub, the bucket that keeps the agent's memory, the hosts the operator lists, such as the npm and PyPI registries, and the hosts the repository's network list allows (repository settings, **Network**). Other names do not resolve, and the timeline names each host a command could not reach. |
| None | Only the model API and that bucket. A session here cannot have a repository: "This deployment's hosted sandboxes have no network for repositories (WLP_E2B_NETWORK=none). Start the session without a repository, or on a machine of yours." |

The **where** menu and the session's side panel say which applies. Every host that is allowed is still a way out: in **Restricted**, a command could push to a repository on GitHub with a credential of its own. Address `169.254.169.254` answers in every mode: it is the microVM's own Firecracker metadata service, not a cloud provider's, and holds nothing of other sandboxes.

## Daytona sandboxes

On a platform that runs on Daytona, each sandbox is a private Linux VM, hosted by Daytona, where commands run as a non-root user. As on E2B, nothing inside the VM confines them. Its network is open: Daytona cannot hold the VM to a list of hosts, so the platform offers no **Restricted** or **None** there. Windlass's and plans' model requests always go through the [model relay](#the-model-relay): commands can read only a placeholder.

## On your machine

A machine runs every agent in the same hardened Docker profile.

Its network mode, set with `--egress`, decides what commands can reach:

- `restricted`, the default for a new pairing: public sites through the runner's web proxy. Your private network, the machine itself, Docker's networks and metadata addresses are refused, except private hosts you name with `--egress-allow`.
- `open`: the internet and your local network, directly. Agents cannot reach each other.
- `none`: no network, and no repository.

See [Network access](/docs/machines#network-access) for the details.

### Agent logins stay on the machine

An agent's login is never inside its container. A Claude Code or Codex login kept on the machine and OpenCode's provider logins live in login volumes that no session mounts. A relay container on the machine reads them, and forwards each session's model requests to the provider. The session gets only a placeholder, signed for that one session, and the relay's address. A plan's token from Windlass goes to a relay of its own for each turn, kept in memory only. Claude Code, Codex and OpenCode sessions keep their relay in every network mode. See [Agent logins stay out of the container](/docs/machines#agent-logins-stay-out-of-the-container).

### What the platform can do there

The platform can ask the runner only for what its protocol names. In short, it can:

- create a sandbox, giving only the profile, the agent and whether it takes screenshots;
- connect to a sandbox, read its state, pause it and remove it;
- run commands in a sandbox, and start, signal and stop its processes;
- read and write text files in a sandbox, and write secret files there;
- save and restore setup snapshots, Git mirrors and an agent's session backups;
- start a turn's model relay, and hand a plan's token to that turn's relay;
- remove a Claude Code or Codex login kept on the machine, when you choose **Switch back to your plan** on **Connections**.

It cannot sign an agent in. That is done only in a terminal on the machine.

With those same requests it builds a repository's [prepared environment](/docs/settings#environment) on the machine: a sandbox where it clones the repository, runs the setup command and the saved checks, and keeps the image only when they pass. It does this only for repositories your sessions or work items ran there lately, never on a machine set to **When named** or **Never** under [Let features use it](/docs/machines#let-features-use-it), and within the machine's snapshot limits.

> **Careful** The platform can run any command in the containers the runner made, every agent's included. In those containers, commands can use the session’s model relay and consume your quota.

### What the platform cannot do there

The runner cannot start a container of another image. It cannot run anything on the machine outside the containers it made. It cannot touch a container or a volume it did not make. It cannot reach a session that did not hand it a ticket.

The platform cannot reach your machine except through its runner. It does not control the machine: whoever runs the machine can change what runs there and what it reports. That is why a session on a machine says that its checks and changes are what the machine reports.

### How the runner proves who it is

The runner makes an Ed25519 key pair when it pairs. The private key stays on the machine. Every connection is signed with it. The platform signs its side too: the runner keeps the platform's key from pairing, prints its fingerprint, and checks every connection against it. A session's connection also needs a ticket that is good once and for one minute. If the machine's clock is more than a minute off, the platform tells the runner, and the Machines page warns you.

## Secrets

You can save secrets for a repository and for your account. A secret's value goes to the platform once and is never shown again. Values are stored encrypted.

A secret reaches the sandbox as an environment variable, never on a command line. It is given to:

- the repository's setup command (a repository secret only, never an account secret);
- MCP servers that read it as `${NAME}`: your own, the ones the repository names, and a repository's once you approve it;
- the agent's commands, and the saved checks the platform runs.

Where a repository has a secret of the same name as an account secret, its agents get the repository's.

- On your machine, secrets go only while **Send saved secrets to this machine** is on.
- Every agent gets them the same way: Windlass, Claude Code, Codex and OpenCode. You are not asked again in each session.
- Planning, review and repository setup turns get none.
- A reviewer's sandbox still runs the repository's setup command with the repository's secrets.

> **Careful** A secret's value is hidden in the timeline, but what a command prints goes to the model, and a manipulated agent could send a secret out once a command has network access. Save only what the agent needs.

### Values are taken out of what you see

The platform takes every saved value out of what it shows and keeps of an agent's work: the timeline, the output of commands and error messages. It shows `[secret:NAME]` instead. A value is also found with `%` escapes, as in an address, and in base64. A value that a program changes in another way before printing it is not recognised. An agent's own session files, which the platform backs up (Claude Code's transcripts, Codex's rollouts, OpenCode's exports), can hold a value that a command printed.

Before a push, the platform also looks for saved values in the changes. If it finds one, nothing is pushed.

## GitHub access

The agent's sandbox is never given your GitHub access. For a clone or a push, the platform makes a token for that one repository that lasts an hour at most, hands it to that one git command, and revokes it when the command ends. See [What the GitHub App may do](/docs/getting-started#what-the-github-app-may-do).
