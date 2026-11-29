# Rizzoma search engine: OpenSearch 2.18 single node with the Ukrainian analyzer plugin.
# Security plugin is disabled because the container is published on host loopback only (127.0.0.1:9201)
# and is reachable only from the Rizzoma server and the search indexer on the same host.
FROM opensearchproject/opensearch:2.18.0
RUN /usr/share/opensearch/bin/opensearch-plugin install --batch analysis-ukrainian
