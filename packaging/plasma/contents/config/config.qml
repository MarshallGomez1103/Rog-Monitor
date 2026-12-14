import QtQuick
import org.kde.plasma.configuration
import "../ui/logic.js" as Logic

ConfigModel {
    ConfigCategory {
        name: Logic.tr("settings_general", Logic.langOf(Qt.locale().name))
        icon: "configure"
        source: "configGeneral.qml"
    }
}
