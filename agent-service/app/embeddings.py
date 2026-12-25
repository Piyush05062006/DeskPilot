"""Turns text into vectors whose closeness reflects meaning. The model runs on this machine,
so it needs no API key and documents are not sent anywhere to be indexed."""
import os
from functools import lru_cache

from fastembed import TextEmbedding

MODEL_NAME = "BAAI/bge-small-en-v1.5"


@lru_cache
def _model():
    return TextEmbedding(MODEL_NAME, cache_dir=os.getenv("EMBED_CACHE") or None)


def embed_documents(texts):
    return [vector.tolist() for vector in _model().embed(texts)]


def embed_query(text):
    return next(iter(_model().query_embed(text))).tolist()
