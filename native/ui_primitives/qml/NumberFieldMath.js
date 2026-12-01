.pragma library
// Numeric formatting, stepping, constraint, and drag-scrub math for NumberField.
// Matches web/src/components/inputs/NumberInput.utils.ts and
// web/src/hooks/useNumberInput.ts.

var DRAG_THRESHOLD = 10
var DRAG_SLOWDOWN_DEAD_ZONE_PX = 10
var DRAG_SLOWDOWN_RAMP_PX = 300
var MIN_SPEED_FACTOR = 0.01
var SHIFT_MIN_SPEED_FACTOR = 0.001
var SHIFT_SLOWDOWN_DIVIDER = 10
var UNBOUNDED_DRAG_SCALE = 0.25

var NUMERIC_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

function hasComma(raw) {
    return typeof raw === "string" && raw.indexOf(",") !== -1
}

function normalizeZero(value) {
    return Object.is(value, -0) ? 0 : value
}

function normalizedBounds(from, to) {
    var hasMin = Number.isFinite(from)
    var hasMax = Number.isFinite(to)
    var min = hasMin ? from : -Infinity
    var max = hasMax ? to : Infinity
    if (hasMin && hasMax && min > max) {
        var tmp = min
        min = max
        max = tmp
    }
    return {
        min: min,
        max: max,
        hasMin: hasMin,
        hasMax: hasMax,
        bounded: hasMin && hasMax && max > min
    }
}

function hasFiniteRange(from, to) {
    return normalizedBounds(from, to).bounded
}

function clamp(value, from, to) {
    var b = normalizedBounds(from, to)
    var result = value
    if (b.hasMin) result = Math.max(b.min, result)
    if (b.hasMax) result = Math.min(b.max, result)
    return normalizeZero(result)
}

function decimalsOf(value) {
    if (!Number.isFinite(value)) return 0
    var s = Math.abs(value).toString()
    var eIndex = s.search(/[eE]/)
    if (eIndex !== -1) {
        var mantissa = s.slice(0, eIndex)
        var exp = parseInt(s.slice(eIndex + 1), 10)
        var dot = mantissa.indexOf(".")
        var frac = dot === -1 ? 0 : mantissa.length - dot - 1
        return Math.max(0, frac - exp)
    }
    var dotIndex = s.indexOf(".")
    return dotIndex === -1 ? 0 : s.length - dotIndex - 1
}

function cleanFloat(value, maxDecimals) {
    if (!Number.isFinite(value)) return value
    if (maxDecimals !== undefined && maxDecimals !== null && maxDecimals >= 0) {
        var d = Math.min(12, Math.floor(maxDecimals))
        return normalizeZero(parseFloat(value.toFixed(d)))
    }
    if (Number.isInteger(value) || Math.abs(value) >= 1e12) {
        return normalizeZero(value)
    }
    return normalizeZero(parseFloat(value.toPrecision(12)))
}

function calculateStep(from, to, integer) {
    var b = normalizedBounds(from, to)
    if (b.hasMin && b.hasMax) {
        var range = b.max - b.min
        if (!integer) {
            if (range <= 2) return 0.01
            if (range <= 50) return 0.1
            if (range <= 100) return 0.5
            return Math.pow(6, Math.floor(Math.log10(range)) - 2)
        }
        if (range <= 20) return 0.1
        if (range <= 1000) return 1
        if (range <= 5000) return 16
        if (range <= 10000) return 32
        return 64
    }
    return integer ? 1 : 0.1
}

function calculateDecimalPlaces(baseStep) {
    if (!Number.isFinite(baseStep) || baseStep <= 0) return 0
    return Math.max(0, Math.ceil(Math.log10(1 / baseStep) - 1e-12))
}

function calculateSpeedFactor(distanceOutside, shiftKey) {
    var d = Math.max(0, Number.isFinite(distanceOutside) ? distanceOutside : 0)
    var t = Math.min(d / DRAG_SLOWDOWN_RAMP_PX, 1)
    var speedFactor = Math.pow(MIN_SPEED_FACTOR, t)
    speedFactor = Math.max(speedFactor, MIN_SPEED_FACTOR)
    if (shiftKey) {
        speedFactor = Math.max(
            speedFactor / SHIFT_SLOWDOWN_DIVIDER,
            SHIFT_MIN_SPEED_FACTOR
        )
    }
    return speedFactor
}

function formatFloat(value, minDecimalPlaces) {
    var minDec = minDecimalPlaces === undefined ? 1 : Math.max(0, Math.floor(minDecimalPlaces))
    var v = cleanFloat(value)
    if (!Number.isFinite(v)) return ""
    var s = v.toString()
    if (s.indexOf("e") !== -1 || s.indexOf("E") !== -1) return s
    var dotIndex = s.indexOf(".")
    if (dotIndex === -1) {
        return minDec > 0 ? v.toFixed(minDec) : s
    }
    var decimals = s.length - dotIndex - 1
    return v.toFixed(Math.max(minDec, decimals))
}

function formatDisplay(value, integer, minDecimals) {
    if (!Number.isFinite(value)) return ""
    if (integer) {
        return String(normalizeZero(Math.round(value)))
    }
    var minDec = minDecimals === undefined ? 0 : Math.max(0, Math.floor(minDecimals))
    if (minDec > 0) {
        return formatFloat(value, minDec)
    }
    return String(cleanFloat(value))
}

function applyValueConstraints(value, from, to, integer, decimalPlaces, baseStep) {
    var b = normalizedBounds(from, to)
    var constrained = value

    if (baseStep !== undefined && baseStep !== null && Number.isFinite(baseStep) && baseStep > 0) {
        var reference = b.hasMin ? b.min : 0
        constrained = reference + Math.round((constrained - reference) / baseStep) * baseStep
    }

    if (integer) {
        constrained = Math.round(constrained)
    } else {
        var dec = Math.min(12, Math.max(0, Number.isFinite(decimalPlaces) ? Math.floor(decimalPlaces) : 2))
        constrained = parseFloat(constrained.toFixed(dec))
    }

    if (b.hasMin) constrained = Math.max(b.min, constrained)
    if (b.hasMax) constrained = Math.min(b.max, constrained)
    return normalizeZero(constrained)
}

function stepValue(current, direction, stepSize, multiplier, from, to, integer) {
    var base = Number.isFinite(current) ? current : clamp(0, from, to)
    var safeStep = Number.isFinite(stepSize) && stepSize > 0 ? stepSize : (integer ? 1 : 0.1)
    var safeMult = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1
    var dir = direction >= 0 ? 1 : -1

    if (integer) {
        var intDelta = Math.max(1, Math.round(safeStep * safeMult))
        return clamp(Math.round(base + dir * intDelta), from, to)
    }

    var delta = dir * safeStep * safeMult
    var decimals = Math.min(
        12,
        Math.max(decimalsOf(safeStep) + (safeMult < 1 ? 1 : 0), decimalsOf(base))
    )
    var next = cleanFloat(base + delta, decimals)
    return clamp(next, from, to)
}

function parseNumericText(raw) {
    if (typeof raw !== "string") return { valid: false, value: NaN }
    var normalized = raw.trim().replace(/,/g, ".")
    if (normalized === "" || !NUMERIC_PATTERN.test(normalized)) {
        return { valid: false, value: NaN }
    }
    var n = Number(normalized)
    if (!Number.isFinite(n)) return { valid: false, value: NaN }
    return { valid: true, value: normalizeZero(n) }
}

function progressRatio(value, from, to) {
    var b = normalizedBounds(from, to)
    if (!b.bounded || !Number.isFinite(value)) return 0
    return Math.max(0, Math.min(1, (value - b.min) / (b.max - b.min)))
}

function computeDragStep(
    deltaX,
    mouseY,
    fieldTop,
    fieldBottom,
    sliderWidth,
    currentDragValue,
    from,
    to,
    integer,
    shiftKey,
    explicitStep
) {
    var b = normalizedBounds(from, to)
    var isOverSlider = mouseY >= fieldTop && mouseY <= fieldBottom
    var isWithinDeadZone =
        mouseY >= fieldTop - DRAG_SLOWDOWN_DEAD_ZONE_PX &&
        mouseY <= fieldBottom + DRAG_SLOWDOWN_DEAD_ZONE_PX

    var distanceOutside = 0
    if (!isWithinDeadZone) {
        distanceOutside = Math.max(
            0,
            mouseY < fieldTop - DRAG_SLOWDOWN_DEAD_ZONE_PX
                ? fieldTop - DRAG_SLOWDOWN_DEAD_ZONE_PX - mouseY
                : mouseY - (fieldBottom + DRAG_SLOWDOWN_DEAD_ZONE_PX)
        )
    }

    var speedFactor = calculateSpeedFactor(distanceOutside, !!shiftKey)

    var baseStep = b.bounded
        ? calculateStep(b.min, b.max, integer)
        : (Number.isFinite(explicitStep) && explicitStep > 0 ? explicitStep : calculateStep(from, to, integer))

    var effectiveStep = shiftKey ? baseStep / 10 : baseStep
    var newValue = currentDragValue

    if (Math.abs(deltaX) >= 0.5) {
        var width = Math.max(1, Number.isFinite(sliderWidth) ? sliderWidth : 180)
        var rawChange = b.bounded
            ? (deltaX / width) * (b.max - b.min)
            : deltaX * effectiveStep * UNBOUNDED_DRAG_SCALE
        var effectiveSpeedFactor = isOverSlider && !shiftKey ? 1.0 : speedFactor
        newValue = currentDragValue + rawChange * effectiveSpeedFactor
    }

    var decimalPlaces = integer ? 0 : calculateDecimalPlaces(effectiveStep)
    var constrained = applyValueConstraints(
        newValue,
        from,
        to,
        integer,
        decimalPlaces,
        isWithinDeadZone ? effectiveStep : undefined
    )

    return {
        value: constrained,
        speedFactor: speedFactor,
        decimalPlaces: decimalPlaces,
        changed: constrained !== currentDragValue
    }
}
