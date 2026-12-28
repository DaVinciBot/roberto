# syntax=docker/dockerfile:1

# Image de Roberto : base (Node et pnpm), deps-prod, build, runtime.
# Aucun secret dans l'image : le conteneur les lit dans des fichiers montés.
# Les deux FROM sont écrits en toutes lettres pour que Dependabot les suive.

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base

ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"

WORKDIR /app

# Node 26 ne livre plus corepack : pnpm est installé par npm, à la version
# exacte du champ packageManager de package.json.
COPY package.json ./
# hadolint ignore=DL3016
RUN npm install --global "$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
	&& rm -rf /root/.npm

# --- Dépendances de production ------------------------------------------
FROM base AS deps-prod

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

# Le jeton n'existe que le temps de ce RUN. L'étape de compilation en a besoin
# pour installer le paquet privé des types de la base.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
	--mount=type=secret,id=npm_token,env=NPM_TOKEN \
	pnpm install --frozen-lockfile --prod --ignore-scripts

# --- Compilation --------------------------------------------------------
FROM base AS build

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
	--mount=type=secret,id=npm_token,env=NPM_TOKEN \
	pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src

# tsc recopie dans dist/ les locales importées en JSON.
RUN pnpm run build

# --- Image finale -------------------------------------------------------
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS runtime

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

# Correctifs Debian ciblés : un `apt-get upgrade` global recopierait dans cette
# couche des paquets sans faille connue. La liste est ce que Trivy signale en
# HIGH ou CRITICAL, avec un correctif, sur l'empreinte ci-dessus : à revoir
# quand elle change ou quand le scan d'image en signale un nouveau.
# npm et npx, inutiles à l'exécution, sont retirés.
#
# DL3008 : pas de version épinglée, le but est de prendre le dernier correctif.
# hadolint ignore=DL3008
RUN apt-get update \
	&& apt-get install -y --no-install-recommends --only-upgrade \
		libc-bin \
		libc6 \
		libssl3t64 \
		libzstd1 \
		login.defs \
		openssl-provider-legacy \
		passwd \
	&& apt-get clean \
	&& rm -rf \
		/var/lib/apt/lists/* \
		/var/cache/apt/archives/* \
		/var/cache/debconf/*-old \
		/var/lib/dpkg/*-old \
		/var/log/apt/* \
		/var/log/dpkg.log \
		/var/log/alternatives.log \
		/usr/local/lib/node_modules/npm \
		/usr/local/bin/npm \
		/usr/local/bin/npx

COPY --from=deps-prod --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

# Utilisateur node de l'image officielle, sans privilège.
USER 1000

EXPOSE 3000

# Le bot a 30 s pour se connecter : la sonde répond 503 jusque-là.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/main.js"]
