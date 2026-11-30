# Image for MCP directories that build and inspect servers in a container,
# such as Glama. It installs the published @nodetool-ai/cli-mcp package and
# starts the NodeTool MCP server over stdio. It needs no secrets: tools that
# call a provider report the missing key when they run.
#
#   docker build -t nodetool-mcp packages/cli-mcp
#   docker run -i --rm nodetool-mcp
#
# Pass provider keys at run time, for example `-e OPENAI_API_KEY=...`.
FROM node:24.22.1-bookworm-slim

# Pin a release with --build-arg NODETOOL_MCP_VERSION=<version>.
ARG NODETOOL_MCP_VERSION=latest

ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

RUN npm install -g "@nodetool-ai/cli-mcp@${NODETOOL_MCP_VERSION}" \
    && npm cache clean --force

USER node
WORKDIR /home/node

ENTRYPOINT ["nodetool-mcp"]
CMD ["serve"]
