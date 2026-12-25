"""A specialist is the phase 2 loop (model -> tools -> model) with its own prompt and tools."""
from langchain_core.messages import AIMessage, SystemMessage
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode

from .tools import Context

FALLBACK = "Sorry, I couldn't complete that request. Please try rephrasing it."


def stopped_early(reply):
    """A cut-off reply may hold half-written output, so it must not be used."""
    return reply.response_metadata.get("finish_reason") in ("length", "content_filter")


def build_specialist(model, prompt, tools):
    model_with_tools = model.bind_tools(tools)

    def call_model(state: MessagesState):
        reply = model_with_tools.invoke([SystemMessage(prompt), *state["messages"]])
        return {"messages": [AIMessage(FALLBACK) if stopped_early(reply) else reply]}

    def next_step(state: MessagesState):
        return "tools" if state["messages"][-1].tool_calls else END

    graph = StateGraph(MessagesState, context_schema=Context)
    graph.add_node("model", call_model)
    graph.add_node("tools", ToolNode(tools))
    graph.add_edge(START, "model")
    graph.add_conditional_edges("model", next_step, ["tools", END])
    graph.add_edge("tools", "model")
    return graph.compile()
