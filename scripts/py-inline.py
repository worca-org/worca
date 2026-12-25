# Why: runs on whatever Python the probe finds, from 3.8: no newer syntax and no packages.
import sys
import types


def main(api):
    source = api.params.get('source') or ''
    if not source.strip():
        raise ValueError('the py card has no source')
    # Why: dataclasses and pickle look a class up in sys.modules, so the snippet needs a real module there.
    module = types.ModuleType('worca_py_card')
    module.__file__ = '<py card>'
    sys.modules[module.__name__] = module
    exec(compile(source, '<py card>', 'exec'), module.__dict__)
    entry = getattr(module, 'main', None)
    if not callable(entry):
        raise TypeError('the source must define `def main(api): …`')
    return entry(api)
