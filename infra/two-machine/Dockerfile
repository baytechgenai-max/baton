# One "machine" for infra/two-machine/run.mjs: Node, git and openssl, plus Baton installed
# from the packed tarballs (pkgs/*.tgz) and the third-party packages vendored next to them
# (pkgs/vendor/*.tgz), offline, the way `npm install <tarballs>` would after a release. The
# same image runs as the hub, Alice's machine, Bob's machine, the git host and the stranger;
# each container has its own filesystem, home directory, hostname and network namespace.
FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssl iproute2 iptables ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY pkgs/ /opt/baton-pkgs/
RUN mkdir -p /opt/baton \
 && cd /opt/baton \
 && echo '{"name":"two-machine-install","private":true}' > package.json \
 && npm install --offline --no-audit --no-fund --ignore-scripts /opt/baton-pkgs/*.tgz /opt/baton-pkgs/vendor/*.tgz \
 && rm -rf /opt/baton-pkgs
ENV PATH=/opt/baton/node_modules/.bin:$PATH
WORKDIR /root
CMD ["sleep", "infinity"]
