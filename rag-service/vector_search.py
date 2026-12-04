"""Use LlamaIndex's Qdrant filter adapter with metadata-only vector hits."""

from llama_index.core.schema import TextNode
from llama_index.core.vector_stores import (
    FilterCondition,
    FilterOperator,
    MetadataFilter,
    MetadataFilters,
    VectorStoreQuery,
    VectorStoreQueryResult,
)
from llama_index.vector_stores.qdrant import QdrantVectorStore


class MetadataVectorStore(QdrantVectorStore):
    def parse_to_query_result(self, response):
        """Return the indexed identifiers without requiring text in Qdrant payloads."""
        ids = [str(point.id) for point in response]
        nodes = [TextNode(id_=point_id, text="", metadata=point.payload or {}) for point_id, point in zip(ids, response)]
        return VectorStoreQueryResult(ids=ids, similarities=[point.score for point in response], nodes=nodes)


def any_value(key, values):
    # QdrantVectorStore maps IN to Qdrant MatchAny, including array intersection.
    return MetadataFilter(key=key, operator=FilterOperator.IN, value=list(values))


def all_filters(*clauses):
    return MetadataFilters(filters=list(clauses), condition=FilterCondition.AND)


def exclude_values(key, values):
    # MatchExcept on an array can match a single nonmatching value. Negate MatchAny instead.
    return MetadataFilters(filters=[any_value(key, values)], condition=FilterCondition.NOT)


def query_vector(index, embedding, limit, filters=None, doc_ids=None):
    return index.query(VectorStoreQuery(
        query_embedding=embedding, similarity_top_k=limit, filters=filters,
        doc_ids=list(doc_ids) if doc_ids is not None else None,
    ))
