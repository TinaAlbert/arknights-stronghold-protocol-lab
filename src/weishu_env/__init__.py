"""Versioned, offline decision environments for strategy research."""

__version__ = "0.5.0"


__all__ = [
    "check_compatibility",
    "list_rule_versions",
    "resolve_rules",
    "validate_dataset",
    "validate_record",
]


def __getattr__(name):
    # Keep import weishu_env lightweight (including before an engine is installed).
    if name in __all__:
        from importlib import import_module

        module = (
            ".rule_selector" if name in {"resolve_rules", "list_rule_versions"} else ".validation"
        )
        return getattr(import_module(module, __name__), name)
    raise AttributeError(name)
