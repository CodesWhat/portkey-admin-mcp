# Multi-stage Dockerfile for Portkey MCP Server
# Supports both stdio (default) and HTTP transport modes

# ============================================
# Stage 1: Builder
# ============================================
FROM node:26.13-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder

WORKDIR /app

# Copy package files first for better layer caching
COPY package.json package-lock.json ./

# Install all dependencies (including devDependencies for build). The build
# needs no lifecycle scripts: esbuild's binary comes from optionalDependencies,
# and lefthook's hook install has no .git here.
RUN npm ci --ignore-scripts

# Copy source files
COPY tsconfig.json ./
COPY src ./src

# Build the TypeScript code
RUN npm run build

# ============================================
# Stage 2: Production
# ============================================
FROM node:26.13-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS production

WORKDIR /app

# Create non-root user for security
RUN addgroup -g 1001 mcpgroup && \
    adduser -u 1001 -G mcpgroup -s /bin/sh -D mcpuser

# Copy package files
COPY package.json package-lock.json ./

# Install production dependencies, then remove package-manager tooling from the
# runtime image. The server executes with node directly and never needs npm/npx.
RUN npm ci --omit=dev && \
    npm cache clean --force && \
    rm -rf /usr/local/lib/node_modules/npm && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx

# Copy built files from builder stage
COPY --from=builder /app/build ./build

# Set ownership to non-root user
RUN chown -R mcpuser:mcpgroup /app

# Environment variables
ENV NODE_ENV=production
ENV MCP_TRANSPORT=stdio
ENV MCP_PORT=3000
ENV MCP_HOST=0.0.0.0
# HTTP production deployments must explicitly choose RATE_LIMIT_STORE=redis or
# opt into single-process memory limits with RATE_LIMIT_SINGLE_PROCESS=true.

# Expose HTTP port (used when MCP_TRANSPORT=http)
EXPOSE 3000

# Health check for HTTP mode
# Only effective when MCP_TRANSPORT=http
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD ["node", "-e", "const transport=process.env.MCP_TRANSPORT?.trim() || 'stdio'; if (transport !== 'http') process.exit(0); const port=process.env.PORT?.trim() || process.env.MCP_PORT?.trim() || 3000; require('http').get('http://127.0.0.1:' + port + '/health', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"]

# Switch to non-root user
USER 1001:1001

# Default command
# - MCP_TRANSPORT=stdio -> node build/index.js
# - MCP_TRANSPORT=http  -> node build/server.js
CMD ["sh", "-c", "if [ \"$(node -p \"process.env.MCP_TRANSPORT?.trim() || 'stdio'\")\" = \"http\" ]; then exec node build/server.js; else exec node build/index.js; fi"]
