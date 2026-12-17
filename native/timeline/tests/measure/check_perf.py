#!/usr/bin/env python3
"""Run isolated stress scenarios. Gate work counters, report wall time only."""
import argparse
import re
import tempfile
import json
import os
from pathlib import Path
import subprocess


def coarse_connections(root):
    files = sorted((root / 'src').rglob('*'))
    inspected = [p for p in files if p.suffix in {'.cpp', '.h'} and not p.name.startswith('tst_')]
    if not inspected:
        raise ValueError('Connection audit inspected no sources')
    inspected += sorted((root / 'qml').rglob('*.qml'))
    result = {}
    for path in inspected:
        # Mask literals and comments without treating URL slashes as comments.
        text = re.sub(r""""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|//[^\n]*|/\*[\s\S]*?\*/""",
                      lambda _: ' ',
                      path.read_text(encoding='utf-8'))
        aliases = dict(re.findall(
            r'\b(\w+)\s*=\s*&\s*TimelineModel\s*::\s*(timelineChanged|clipsChanged)\b', text))
        signals = []
        for argument in re.findall(r'\bconnect\s*\(\s*[^,;]*,\s*([^,;]+)', text):
            direct = re.search(r'&\s*TimelineModel\s*::\s*(timelineChanged|clipsChanged)\b', argument)
            legacy = re.search(r'\bSIGNAL\s*\(\s*(timelineChanged|clipsChanged)\s*\(', argument)
            signal = direct[1] if direct else legacy[1] if legacy else aliases.get(argument.strip())
            if signal:
                signals.append(signal)
        if path.suffix == '.qml':
            signals += re.findall(r'\b(?:function\s+)?on(TimelineChanged|ClipsChanged)\s*(?:\(|:)', text)
            signals = [signal[0].lower() + signal[1:] for signal in signals]
        if signals:
            result[path.relative_to(root).as_posix()] = {name: signals.count(name) for name in set(signals)}
    return result


def check_connections(root, baseline, prior=None):
    if prior is not None:
        for filename, signals in baseline.items():
            for signal, limit in signals.items():
                ceiling = prior.get(filename, {}).get(signal, 0)
                if type(limit) is not int or limit < 0 or limit > ceiling:
                    raise ValueError(f'{filename}: {signal} baseline {limit} exceeds prior {ceiling}')
    actual = coarse_connections(root)
    for filename, signals in actual.items():
        for signal, count in signals.items():
            limit = baseline.get(filename, {}).get(signal, 0)
            if type(limit) is not int or limit < 0 or count > limit:
                raise ValueError(f'{filename}: {signal} connections {count} exceeds {limit}')
    return actual


def reject_constant(value):
    raise ValueError(f'Non-finite JSON number: {value}')


def loads(text):
    return json.loads(text, parse_constant=reject_constant)


def check(actual, ceiling):
    if actual.keys() != ceiling.keys():
        raise ValueError(f'Counter schema changed: {actual.keys()} != {ceiling.keys()}')
    for key, value in actual.items():
        limit = ceiling[key]
        if type(value) is not int or type(limit) is not int or value < 0 or limit < 0:
            raise ValueError(f'{key}: counters and ceilings must be non-negative integers')
        if value > limit:
            raise ValueError(f'{key}: {value} exceeds {limit}')


def ratchet(budget, base, allow_new=False):
    current = budget['scenarios'].keys()
    previous = base['scenarios'].keys()
    if not previous <= current or (current != previous and not allow_new):
        raise ValueError('Budget scenario schema changed')
    for scenario, ceilings in base['scenarios'].items():
        # New counters require explicit adoption. Existing counters retain their ceilings.
        current = budget['scenarios'][scenario]
        added = current.keys() - ceilings.keys()
        check(current, dict(ceilings, **{name: current[name] if allow_new else 0 for name in added}))
    old_edits = base.get('editCounters', {})
    new_edits = budget.get('editCounters', {})
    if not old_edits.keys() <= new_edits.keys():
        raise ValueError('Per-edit budget scenarios removed')
    for scenario, operations in new_edits.items():
        previous = old_edits.get(scenario, {})
        if not previous.keys() <= operations.keys():
            raise ValueError('Per-edit budget operations removed')
        for operation, limits in operations.items():
            prior = previous.get(operation, {})
            if not prior.keys() <= limits.keys():
                raise ValueError('Per-edit counters removed')
            check(limits, dict(prior, **{key: limits[key] if allow_new else 0 for key in limits.keys() - prior.keys()}))
    old_bindings = base.get('bindingCeilings', {})
    new_bindings = budget.get('bindingCeilings', {})
    if not old_bindings.keys() <= new_bindings.keys():
        raise ValueError('Binding ceiling scenarios removed')
    if new_bindings.keys() != old_bindings.keys() and not allow_new:
        raise ValueError('Binding ceiling scenario schema changed')
    for scenario, limit in new_bindings.items():
        prior = old_bindings.get(scenario, limit if allow_new else 0)
        check({'bindingsPerStep': limit}, {'bindingsPerStep': prior})


def check_edit_counters(actual, ceilings):
    operations = actual.get('operations', [])
    if not operations:
        raise ValueError('Per-edit audit inspected no operations')
    for operation in operations:
        limits = ceilings[str(operation['operation'])]
        if 'dataChangedRows' not in limits:
            raise ValueError('Per-edit budget must include dataChangedRows')
        check({key: operation[key] for key in limits}, limits)


def check_bindings(profile_summary, ceiling):
    if 'bindingsPerStep' not in profile_summary:
        raise ValueError('Profile summary missing bindingsPerStep counter')
    check({'bindingsPerStep': profile_summary['bindingsPerStep']}, {'bindingsPerStep': ceiling})


def result_from(stdout):
    lines = [line.removeprefix('PERF_RESULT=') for line in stdout.splitlines() if line.startswith('PERF_RESULT=')]
    if len(lines) != 1:
        raise ValueError('Expected exactly one measurement result')
    actual = loads(lines[0])
    if actual['stress'] != {'clips': 2000, 'tracks': 64, 'notes': 20000, 'markers': 500} or actual['scene']['pianoRollNotesCount'] != 2000:
        raise ValueError(f'Incomplete stress scene: {actual["scene"]}')
    motion = actual.get('motion', {})
    if actual.get('scenario') == 'playback' and motion.get('clockAdvanceMs', 0) <= 0:
        raise ValueError('Playback clock did not advance')
    if actual.get('scenario') == 'zoom' and (motion.get('zoomInFrames', 0) <= 0 or motion.get('zoomOutFrames', 0) <= 0):
        raise ValueError('Zoom must change scale in both directions')
    return actual


def check_visible_parity(exact, coarse):
    frames = exact.get('visibleStates', [])
    if coarse.get('refreshOracle') != 'full-invalidation':
        raise ValueError('Parity reference must force independent refreshes')
    if not frames or len(frames) != exact['frames'] or frames != coarse.get('visibleStates'):
        raise ValueError('Exact and coarse notifications produced different rendered frames')


def update_budget(path, scenario, counters, base, allow_new=False):
    # Lock a stable sibling inode: replacing the budget changes its own inode.
    with path.with_suffix(path.suffix + '.lock').open('a') as lock:
        if os.name == 'nt':
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        budget = loads(path.read_text(encoding='utf-8'))
        if base is not None:
            ratchet(budget, base, allow_new)
        check(counters, budget['scenarios'][scenario])
        budget['scenarios'][scenario] = counters
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as output:
                temporary = Path(output.name)
                output.write(json.dumps(budget, indent=2) + '\n')
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--binary', required=True)
    parser.add_argument('--scenario', required=True)
    parser.add_argument('--budget', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--agent', action='store_true')
    parser.add_argument('--history', action='store_true')
    parser.add_argument('--update', action='store_true', help='Lower this scenario to measured counters without raising a ceiling')
    parser.add_argument('--record', action='store_true', help='Print counters without enforcing ceilings')
    parser.add_argument('--base-budget', type=Path, help='Use an explicit reviewed baseline instead of the checkout budget')
    parser.add_argument('--allow-new-budget', action='store_true', help='Explicit initial adoption of a budget file, scenario or counter')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    connections_path = Path(__file__).with_name('coarse-connections.json')
    check_connections(root, loads(connections_path.read_text(encoding='utf-8')))
    if args.agent and args.scenario not in ("model_change", "note_patch"):
        parser.error("--agent requires --scenario model_change or note_patch")
    if args.history and (args.scenario != 'note_patch' or args.agent):
        parser.error('--history requires --scenario note_patch without --agent')
    budget = loads(args.budget.read_text(encoding='utf-8'))
    for ceilings in budget['scenarios'].values():
        check(ceilings, ceilings)
    base = loads(args.base_budget.read_text(encoding='utf-8')) if args.base_budget else budget
    if base is not None:
        ratchet(budget, base, args.allow_new_budget)
    frames = {'playback': 120, 'scroll': 120, 'zoom': 120, 'clip_drag': 90, 'note_drag': 60, 'model_change': 40, 'note_patch': 40,
              'trim_drag': 100, 'ripple_trim': 100, 'keyframe_drag': 100, 'effect_param_drag': 100,
              'fader_drag': 100, 'split': 100, 'paste': 100, 'note_nudge': 60, 'note_nudge_all': 60}[args.scenario]
    env = dict(os.environ, QT_QPA_PLATFORM='offscreen', QSG_RENDER_LOOP='basic',
               QT_SCALE_FACTOR='1', QT_FONT_DPI='96', QT_QUICK_CONTROLS_STYLE='Basic')
    if env.get('NT_TIMELINE_PERF_GPU') == '1':
        env.pop('QT_QUICK_BACKEND', None)
    else:
        env['QT_QUICK_BACKEND'] = 'software'

    verify_coarse = args.scenario in ('model_change', 'note_patch')

    def run(profile, coarse=False, capture=False):
        command = [args.binary, '--scenario', args.scenario, '--frames', str(frames), '--warmup', '12',
                   '--prof-out', str(args.output.with_suffix('.coarse.json') if coarse else args.output.with_suffix('.presentation.json') if capture else args.output if profile else args.output.with_suffix('.timing.json'))]
        if capture:
            command.append('--capture-state')
            if coarse:
                command.append('--refresh-oracle')
        if profile:
            command.append('--profile')
        if args.agent:
            command.append('--agent')
        if args.history:
            command.append('--history')
        result = subprocess.run(command, env=dict(env, NT_TIMELINE_DEBUG_COARSE='1' if coarse else '0'), text=True, capture_output=True, timeout=170)
        if result.returncode:
            raise RuntimeError(f'Harness failed ({result.returncode})\n{result.stdout}\n{result.stderr[-5000:]}')
        return result_from(result.stdout)

    actual = run(False)
    if verify_coarse:
        presentation = run(False, capture=True)
        compatibility = run(False, coarse=True, capture=True)
        check_visible_parity(presentation, compatibility)
    scenario = ('agent_note_patch' if args.scenario == 'note_patch' else 'agent') if args.agent else args.scenario
    if args.history:
        scenario = 'undo_redo'
    if args.update or not args.record:
        check(actual['counters'], budget['scenarios'][scenario])
    if not args.record and scenario in budget.get('editCounters', {}):
        check_edit_counters(actual, budget['editCounters'][scenario])
    profile = run(True)
    actual['profileSummary'] = profile.get('profileSummary', {})
    binding_ceilings = budget.get('bindingCeilings', {})
    if not args.record and scenario in binding_ceilings:
        check_bindings(actual['profileSummary'], binding_ceilings[scenario])
    if args.update:
        update_budget(args.budget, scenario, actual['counters'], base, args.allow_new_budget)
    print(json.dumps(actual, indent=2))


if __name__ == '__main__':
    main()
