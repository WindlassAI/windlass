ARG WINDLASS_IMAGE
FROM ${WINDLASS_IMAGE}
USER root
COPY --chmod=0444 process.py /usr/local/lib/wlp-daytona-process.py
# The toolbox can launch the fixed bridge as either guest identity. Neither can invoke sudo.
RUN apt-get update && apt-get install -y --no-install-recommends sudo && rm -rf /var/lib/apt/lists/* \
 && useradd --system --home-dir /var/lib/wlp-launcher --shell /bin/sh wlp-launcher \
 && install -d -m 0755 /var/lib/wlp-launcher \
 && printf '%s\n' 'Defaults:wlp-launcher !use_pty' \
    'wlp-launcher ALL=(agent,nobody) NOPASSWD: /usr/bin/setpriv --no-new-privs /usr/bin/python3 -I /usr/local/lib/wlp-daytona-process.py' \
    > /etc/sudoers.d/wlp-launcher \
 && chmod 0440 /etc/sudoers.d/wlp-launcher && visudo -cf /etc/sudoers
# What a harness image needs on Daytona's Open profile, as root (server/src/sandbox/harnesses.ts `rootSetup`):
# for Claude Code, Open's managed policy in place of the image's Strict one. Print it with
# `cd server && npx tsx ../scripts/harness-root-setup.ts <harness> daytona`; left empty, the image stays as built.
ARG ROOT_SETUP=""
RUN if [ -n "$ROOT_SETUP" ]; then $ROOT_SETUP; fi
USER wlp-launcher
ENV HOME=/var/lib/wlp-launcher
