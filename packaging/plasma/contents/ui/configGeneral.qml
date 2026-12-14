import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM
import "logic.js" as Logic

KCM.SimpleKCM {
    readonly property string lang: Logic.langOf(Qt.locale().name)
    property alias cfg_command: commandField.text
    property alias cfg_intervalSec: intervalBox.value
    property string cfg_commandDefault
    property int cfg_intervalSecDefault

    Kirigami.FormLayout {
        QQC2.TextField {
            id: commandField
            Kirigami.FormData.label: Logic.tr("settings_command", lang)
            Accessible.name: Logic.tr("settings_command", lang)
            Layout.minimumWidth: Kirigami.Units.gridUnit * 16
            font.family: Kirigami.Theme.fixedWidthFont.family
        }
        QQC2.Label {
            text: Logic.tr("settings_hint", lang)
            wrapMode: Text.WordWrap
            Layout.maximumWidth: Kirigami.Units.gridUnit * 20
            opacity: 0.7
        }
        QQC2.SpinBox {
            id: intervalBox
            Kirigami.FormData.label: Logic.tr("settings_interval", lang)
            Accessible.name: Logic.tr("settings_interval", lang)
            from: 2
            to: 60
        }
    }
}
