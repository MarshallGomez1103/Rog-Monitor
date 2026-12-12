// ROG Monitor — plasmoide para KDE Plasma 6.
// Lee `monitor --json-summary` (resumen pequeño del backend, ver src/rog_monitor/widget_summary.py)
// con el motor "executable" de Plasma5Support cada intervalSec segundos (5 s por defecto).
// Neutro por defecto: ámbar (neutralTextColor) y rojo (negativeTextColor) solo en umbrales,
// y siempre con texto/marca además del color. Sin fondos propios: esquinas del tema.
import QtQuick
import QtQuick.Layouts
import org.kde.plasma.plasmoid
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.components as PlasmaComponents
import org.kde.plasma.plasma5support as P5Support
import org.kde.kirigami as Kirigami
import "logic.js" as Logic

PlasmoidItem {
    id: root

    readonly property string lang: Logic.langOf(Qt.locale().name)
    readonly property string command: Plasmoid.configuration.command
    readonly property int intervalSec: Math.max(2, Plasmoid.configuration.intervalSec)
    property var summary: null
    property bool failed: false
    property bool running: false
    property double runStartedMs: 0
    property double lastOkMs: 0
    property double nowMs: Date.now()
    readonly property bool stale: Logic.isStale(lastOkMs, nowMs, intervalSec)
    readonly property bool hasGpu: summary !== null && (summary.gpu.temp !== null || summary.gpu.usage !== null)
    readonly property string worst: summary ? Logic.worstLevel(summary.cpu.level, summary.gpu.level) : "na"
    readonly property string statusText: failed ? Logic.tr("backend_error", lang)
        : stale ? Logic.tr("stale", lang, { s: Math.round((nowMs - lastOkMs) / 1000) })
        : summary === null ? Logic.tr("no_data", lang) : ""

    function colorFor(level) {
        var role = Logic.levelRole(level)
        if (role === "negative")
            return Kirigami.Theme.negativeTextColor
        if (role === "neutral")
            return Kirigami.Theme.neutralTextColor
        return Kirigami.Theme.textColor
    }
    // Marca no cromática para la vista compacta (el texto completo va en el tooltip).
    function mark(level) {
        return (level === "hot" || level === "crit") ? "!" : ""
    }

    Plasmoid.status: worst === "crit" ? PlasmaCore.Types.NeedsAttentionStatus : PlasmaCore.Types.ActiveStatus
    Plasmoid.icon: "utilities-system-monitor"
    toolTipMainText: "ROG Monitor"
    toolTipSubText: (statusText ? statusText + "\n" : "") + (failed ? "" : Logic.tooltipText(summary, lang))

    P5Support.DataSource {
        id: exec
        engine: "executable"
        connectedSources: []
        onNewData: function (sourceName, data) {
            disconnectSource(sourceName)
            root.running = false
            root.nowMs = Date.now()
            var parsed = data["exit code"] === 0 ? Logic.parseSummary(data["stdout"]) : null
            if (parsed) {
                root.summary = parsed
                root.failed = false
                root.lastOkMs = root.nowMs
            } else {
                root.failed = true
            }
        }
    }

    Timer {
        interval: root.intervalSec * 1000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: {
            root.nowMs = Date.now()
            // Nunca dos lecturas a la vez; si una se colgó (>4 intervalos) se suelta y se reintenta.
            if (root.running && root.nowMs - root.runStartedMs < root.intervalSec * 4000)
                return
            if (root.running) {
                exec.disconnectSource(root.command)
                root.failed = true
            }
            if (!root.command)
                return
            root.running = true
            root.runStartedMs = root.nowMs
            exec.connectSource(root.command)
        }
    }

    compactRepresentation: MouseArea {
        id: compact
        readonly property bool vertical: Plasmoid.formFactor === PlasmaCore.Types.Vertical
        // Cuadrado: el lado libre copia al lado que fija el panel.
        Layout.minimumWidth: vertical ? 0 : height
        Layout.preferredWidth: vertical ? -1 : height
        Layout.minimumHeight: vertical ? width : 0
        Layout.preferredHeight: vertical ? width : -1
        hoverEnabled: true
        activeFocusOnTab: true
        onClicked: root.expanded = !root.expanded
        Keys.onPressed: function (event) {
            if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
                root.expanded = !root.expanded
                event.accepted = true
            }
        }
        Accessible.role: Accessible.Button
        Accessible.name: "ROG Monitor"
        Accessible.description: root.toolTipSubText

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: Math.round(Math.min(parent.width, parent.height) * 0.06)
            spacing: 0
            opacity: (root.failed || root.stale) ? 0.5 : 1

            PlasmaComponents.Label {
                Layout.fillWidth: true
                Layout.fillHeight: true
                text: root.summary ? Logic.fmtTemp(root.summary.cpu.temp) + root.mark(root.summary.cpu.level) : "—"
                color: root.colorFor(root.summary ? root.summary.cpu.level : "na")
                font.family: Kirigami.Theme.fixedWidthFont.family
                font.pixelSize: height
                fontSizeMode: Text.Fit
                minimumPixelSize: 6
                horizontalAlignment: Text.AlignHCenter
                verticalAlignment: Text.AlignVCenter
                Accessible.ignored: true
            }
            PlasmaComponents.Label {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: root.hasGpu
                text: root.summary ? Logic.fmtTemp(root.summary.gpu.temp) + root.mark(root.summary.gpu.level) : ""
                color: root.colorFor(root.summary ? root.summary.gpu.level : "na")
                opacity: 0.85
                font.family: Kirigami.Theme.fixedWidthFont.family
                font.pixelSize: height
                fontSizeMode: Text.Fit
                minimumPixelSize: 6
                horizontalAlignment: Text.AlignHCenter
                verticalAlignment: Text.AlignVCenter
                Accessible.ignored: true
            }
        }
    }

    fullRepresentation: ColumnLayout {
        Layout.preferredWidth: Kirigami.Units.gridUnit * 14
        Layout.minimumWidth: Kirigami.Units.gridUnit * 10
        spacing: Kirigami.Units.smallSpacing

        GridLayout {
            Layout.fillWidth: true
            columns: 3
            columnSpacing: Kirigami.Units.largeSpacing
            rowSpacing: Kirigami.Units.smallSpacing

            Item { Layout.fillWidth: true }
            PlasmaComponents.Label { text: Logic.tr("temp", root.lang); opacity: 0.7; Layout.alignment: Qt.AlignRight }
            PlasmaComponents.Label { text: Logic.tr("usage", root.lang); opacity: 0.7; Layout.alignment: Qt.AlignRight }

            PlasmaComponents.Label { text: Logic.tr("cpu", root.lang); Layout.fillWidth: true }
            PlasmaComponents.Label {
                Layout.alignment: Qt.AlignRight
                text: root.summary ? Logic.fmtTemp(root.summary.cpu.temp) : "—"
                color: root.colorFor(root.summary ? root.summary.cpu.level : "na")
                font.family: Kirigami.Theme.fixedWidthFont.family
            }
            PlasmaComponents.Label {
                Layout.alignment: Qt.AlignRight
                text: root.summary ? Logic.fmtPct(root.summary.cpu.usage) : "—"
                font.family: Kirigami.Theme.fixedWidthFont.family
            }

            PlasmaComponents.Label { text: Logic.tr("gpu", root.lang); Layout.fillWidth: true; visible: root.hasGpu }
            PlasmaComponents.Label {
                visible: root.hasGpu
                Layout.alignment: Qt.AlignRight
                text: root.summary ? Logic.fmtTemp(root.summary.gpu.temp) : "—"
                color: root.colorFor(root.summary ? root.summary.gpu.level : "na")
                font.family: Kirigami.Theme.fixedWidthFont.family
            }
            PlasmaComponents.Label {
                visible: root.hasGpu
                Layout.alignment: Qt.AlignRight
                text: root.summary ? Logic.fmtPct(root.summary.gpu.usage) : "—"
                font.family: Kirigami.Theme.fixedWidthFont.family
            }
        }

        // Estado en texto (caliente / crítico), no solo color.
        PlasmaComponents.Label {
            Layout.fillWidth: true
            readonly property string cpuState: root.summary ? Logic.levelText(root.summary.cpu.level, root.lang) : ""
            readonly property string gpuState: root.summary ? Logic.levelText(root.summary.gpu.level, root.lang) : ""
            visible: cpuState !== "" || gpuState !== ""
            text: [cpuState ? Logic.tr("cpu", root.lang) + ": " + cpuState : "",
                   gpuState ? Logic.tr("gpu", root.lang) + ": " + gpuState : ""].filter(function (s) { return s !== "" }).join(" · ")
            color: root.colorFor(root.worst)
        }

        Kirigami.Separator { Layout.fillWidth: true }

        RowLayout {
            Layout.fillWidth: true
            PlasmaComponents.Label { text: Logic.tr("profile", root.lang); opacity: 0.7 }
            Item { Layout.fillWidth: true }
            PlasmaComponents.Label {
                text: Logic.profileLabel(root.summary ? root.summary.profile : null, root.lang)
                font.family: Kirigami.Theme.fixedWidthFont.family
            }
        }

        PlasmaComponents.Label {
            Layout.fillWidth: true
            visible: root.statusText !== ""
            text: root.statusText
            wrapMode: Text.WordWrap
            opacity: 0.7
        }
    }
}
