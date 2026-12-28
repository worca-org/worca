# Why: runs on whatever Python the probe finds, from 3.8: no newer syntax and no packages.
import asyncio
import importlib.machinery
import importlib.util
import inspect
import json
import os
import sys
import traceback

# Why: set here, not in the environment, where it would change every Python tool the program starts.
sys.dont_write_bytecode = True


def _reserve_stdout():
    try:
        sys.stdout.flush()
        keep = os.dup(1)
        os.dup2(2, 1)
        return os.fdopen(keep, 'w', encoding='utf-8', newline='')
    except (OSError, ValueError, AttributeError):
        return sys.stdout


# Why: child processes inherit fd 1: rebinding sys.stdout alone would let them write into the frame.
_FRAME_OUT = _reserve_stdout()
_LOGS = []
_ERR = sys.stderr

for _stream in (sys.stdin, sys.stderr):
    # Why: an unprintable byte in a log line must not end the run, and Windows consoles default to cp1252.
    if hasattr(_stream, 'reconfigure'):
        try:
            _stream.reconfigure(encoding='utf-8', errors='replace')
        except (ValueError, OSError):
            pass


class Api(dict):
    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError:
            raise AttributeError('no "%s" here (has: %s)' % (name, ', '.join(sorted(str(k) for k in self)) or 'nothing')) from None

    def __setattr__(self, name, value):
        self[name] = value

    def __delattr__(self, name):
        try:
            del self[name]
        except KeyError:
            raise AttributeError(name) from None


def _wrap(value):
    if isinstance(value, dict):
        return Api((key, _wrap(item)) for key, item in value.items())
    if isinstance(value, list):
        return [_wrap(item) for item in value]
    return value


def _log(level, msg):
    _ERR.write('[%s] %s\n' % (level, msg))
    _ERR.flush()


def _load(path):
    directory = os.path.dirname(os.path.abspath(path))
    if directory not in sys.path:
        sys.path.insert(0, directory)
    # Why: spec_from_file_location() picks the loader by suffix and gives None for a file not named .py.
    loader = importlib.machinery.SourceFileLoader('worca_user_script', path)
    spec = importlib.util.spec_from_file_location('worca_user_script', path, loader=loader)
    if spec is None or spec.loader is None:
        raise ImportError('cannot load script module: ' + str(path))
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


async def _resolve(value):
    return await value


def _run(envelope, path):
    api = Api(
        inputs=_wrap(envelope.get('inputs') or {}),
        outputs=_wrap(envelope.get('outputs') or {}),
        params=_wrap(envelope.get('params') or {}),
        ctx=_wrap(envelope.get('ctx') or {}),
        verdictPath=envelope.get('verdictPath'),
        node=_wrap(envelope.get('node') or {}),
        execution=_wrap(envelope.get('execution') or {}),
        log=_log,
    )
    module = _load(path)
    entry = getattr(module, 'main', None)
    if not callable(entry):
        raise TypeError('script module has no callable main(api): ' + str(path))
    result = entry(api)
    if inspect.isawaitable(result):
        result = asyncio.run(_resolve(result))
    returned = result if isinstance(result, dict) else {}
    frame = {'ok': True, 'logs': _LOGS}
    if isinstance(returned.get('outputs'), dict):
        frame['outputs'] = returned['outputs']
    if 'verdict' in returned:
        frame['verdict'] = returned['verdict']
    if isinstance(returned.get('summary'), str):
        frame['summary'] = returned['summary']
    return frame


def _message(err):
    text = str(err)
    if not text:
        return err.__class__.__name__
    if isinstance(err, KeyError):
        return 'KeyError: ' + text
    return text


def _encode(frame):
    try:
        return json.dumps(frame, allow_nan=False)
    except Exception as err:
        return json.dumps({'ok': False, 'logs': _LOGS,
                           'error': {'message': 'frame is not serializable: ' + (str(err) or err.__class__.__name__)}})


def main():
    try:
        raw = sys.stdin.read()
        envelope = json.loads(raw) if raw.strip() else {}
        path = sys.argv[1] if len(sys.argv) > 1 else None
        if not path:
            raise ValueError('worca_script.py: no program file argument')
        sys.stdout = sys.stderr
        frame = _run(envelope, path)
    except Exception as err:
        frame = {'ok': False, 'logs': _LOGS,
                 'error': {'message': _message(err), 'stack': traceback.format_exc()}}
    # Why: sys.stdout stays on stderr: an atexit hook or a thread may still print after the frame.
    _FRAME_OUT.write(_encode(frame))
    _FRAME_OUT.flush()
    sys.exit(0)


if __name__ == '__main__':
    main()
