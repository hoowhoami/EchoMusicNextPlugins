pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import EchoMusic.PluginSdk
import EchoMusic.Controls
import EchoMusic.Theme

ColumnLayout {
    id: root
    objectName: "xiaomiCastSettings"
    required property EchoPluginContext plugin
    readonly property var status: plugin.ui.state
    readonly property bool signedIn: !!status.signedIn
    readonly property bool busy: !!status.busy
    readonly property string mode: status.mode || "auto"
    implicitWidth: 480
    spacing: 18

    component Caption: Label {
        Layout.fillWidth: true
        textFormat: Text.PlainText
        font: Theme.font(12, Theme.regularWeight)
        color: Theme.floatingSecondaryText
        wrapMode: Text.Wrap
    }
    component Heading: Label {
        Layout.fillWidth: true
        textFormat: Text.PlainText
        font: Theme.font(14, Theme.boldWeight)
        color: Theme.floatingText
        elide: Text.ElideRight
    }
    readonly property string phase: status.loginPhase || "idle"
    readonly property bool scanning: !signedIn && phase !== "idle"
    readonly property bool failed: phase === "error" || qr.status === Image.Error
    readonly property bool waiting: phase === "request" || qr.status === Image.Loading

    // Soft speaker waves are decorative and only exist on the welcome screen.
    component Wave: Row {
        required property bool reverse
        spacing: 5
        layoutDirection: reverse ? Qt.RightToLeft : Qt.LeftToRight
        Repeater {
            model: root.signedIn || root.scanning ? [] : [5, 8, 14, 9, 24, 32, 15, 22, 47, 31, 15, 25, 13, 7]
            delegate: Rectangle {
                required property int index
                required property int modelData
                width: 4
                height: modelData
                radius: 2
                y: (48 - height) / 2
                color: Theme.withAlpha("#ee773a", 0.12 + index * .028)
            }
        }
    }
    Rectangle {
        Layout.fillWidth: true
        visible: !root.signedIn && !root.scanning
        implicitHeight: welcome.implicitHeight + 44
        radius: Theme.cardRadius
        gradient: Gradient {
            GradientStop {
                position: 0
                color: Theme.withAlpha("#f58842", .12)
            }
            GradientStop {
                position: 1
                color: Theme.withAlpha("#f58842", .025)
            }
        }
        ColumnLayout {
            id: welcome
            width: parent.width - 32
            x: 16
            y: 22
            spacing: 8
            Item {
                id: artwork
                Layout.fillWidth: true
                implicitHeight: 96
                Wave {
                    visible: artwork.width > 372
                    anchors.right: halo.left
                    anchors.rightMargin: 8
                    y: (artwork.height - 48) / 2
                    reverse: false
                }
                Rectangle {
                    id: halo
                    anchors.centerIn: parent
                    width: 96
                    height: width
                    radius: width / 2
                    color: Theme.withAlpha("#f68036", .08)
                    Rectangle {
                        anchors.centerIn: parent
                        width: 80
                        height: width
                        radius: width / 2
                        color: Theme.withAlpha("#f68036", .15)
                    }
                    Image {
                        anchors.centerIn: parent
                        source: artwork.visible ? "icon.svg" : ""
                        sourceSize: Qt.size(144, 144)
                        width: 60
                        height: width
                    }
                }
                Wave {
                    visible: artwork.width > 372
                    anchors.left: halo.right
                    anchors.leftMargin: 8
                    y: (artwork.height - 48) / 2
                    reverse: true
                }
            }
            Heading {
                text: qsTr("连接小爱音箱")
                horizontalAlignment: Text.AlignHCenter
                font: Theme.font(21, Theme.boldWeight)
            }
            Caption {
                text: root.status.message || qsTr("使用米家 App 扫码登录小米账号，同步你的音箱")
                font: Theme.font(13, Theme.regularWeight)
                horizontalAlignment: Text.AlignHCenter
            }
            EchoButton {
                objectName: "speakerLogin"
                Layout.alignment: Qt.AlignHCenter
                Layout.topMargin: 10
                Layout.preferredWidth: 168
                text: root.status.restoring ? qsTr("正在恢复登录…") : root.status.savedLogin ? qsTr("恢复登录") : qsTr("扫码登录")
                glyph: root.status.savedLogin ? "refresh" : "qrcode"
                size: EchoButton.Large
                colors: Theme.floating
                enabled: !root.busy
                onClicked: root.plugin.executeCommand(root.status.savedLogin ? "speaker.restore" : "speaker.login", {
                    windows: Qt.platform.os === "windows"
                })
            }
        }
    }
    ColumnLayout {
        visible: root.scanning
        Layout.fillWidth: true
        Layout.topMargin: 6
        spacing: 10
        Heading {
            text: qsTr("登录小米账号")
            horizontalAlignment: Text.AlignHCenter
            font: Theme.font(23, Theme.boldWeight)
        }
        Caption {
            text: root.failed ? qsTr("点击刷新图标重新获取二维码") : root.phase === "confirm" ? qsTr("扫码成功") : qsTr("打开米家 App，使用「扫一扫」扫描下方二维码")
            horizontalAlignment: Text.AlignHCenter
            font: Theme.font(13, Theme.regularWeight)
        }
        Item {
            Layout.alignment: Qt.AlignHCenter
            implicitWidth: 204
            implicitHeight: 204
            Item {
                anchors.centerIn: parent
                width: root.phase === "confirm" ? 156 : 204
                height: width
                clip: root.phase === "confirm"
                Image {
                    id: qr
                    objectName: "loginQrImage"
                    anchors.centerIn: parent
                    width: 204
                    height: width
                    source: root.status.image || ""
                    sourceSize: Qt.size(408, 408)
                    cache: false
                    smooth: false
                    fillMode: Image.PreserveAspectFit
                    opacity: root.phase === "confirm" ? 0.06 : 1
                }
            }
            Rectangle {
                anchors.centerIn: parent
                visible: root.phase !== "scan" || root.failed || root.waiting
                width: 60
                height: width
                radius: 30
                color: Theme.withAlpha(root.failed ? Theme.floating.danger : Theme.floating.accent, .12)
                EchoIcon {
                    anchors.centerIn: parent
                    visible: !root.waiting
                    name: root.failed ? "info-circle" : "check"
                    color: root.failed ? Theme.floating.dangerText : Theme.floating.accentText
                    width: 30
                    height: 30
                }
                EchoSpinner {
                    anchors.centerIn: parent
                    visible: root.waiting
                    resourceActive: visible
                    color: Theme.floating.accentText
                }
            }
        }
        Item {
            Layout.alignment: Qt.AlignHCenter
            Layout.preferredWidth: Math.min(root.width, 360)
            implicitHeight: 36
            Label {
                anchors.centerIn: parent
                width: parent.width - 72
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                font: Theme.font(13, Theme.semiboldWeight)
                textFormat: Text.PlainText
                color: root.failed ? Theme.floating.dangerText : Theme.floating.accentText
                text: root.failed ? root.status.message || qsTr("二维码加载失败，请刷新") : root.waiting ? qsTr("正在获取二维码…") : root.phase === "confirm" ? qsTr("请在手机上确认登录") : qsTr("等待扫码")
            }
            EchoIconButton {
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                visible: root.failed
                text: qsTr("重新获取二维码")
                glyph: "refresh"
                colors: Theme.floating
                onClicked: root.plugin.executeCommand("speaker.retry", {
                    windows: Qt.platform.os === "windows"
                })
            }
        }
        EchoSoftButton {
            Layout.alignment: Qt.AlignHCenter
            colors: Theme.floating
            text: root.failed ? qsTr("返回") : qsTr("取消登录")
            onClicked: root.plugin.executeCommand("speaker.logout", {})
        }
    }
    Rectangle {
        Layout.fillWidth: true
        visible: root.signedIn
        implicitHeight: account.implicitHeight + 28
        radius: Theme.cardRadius
        color: Theme.floating.mutedSurface
        RowLayout {
            id: account
            x: 14
            y: 14
            width: parent.width - 28
            spacing: 12
            Image {
                source: root.signedIn ? "icon.svg" : ""
                Layout.preferredWidth: 42
                Layout.preferredHeight: 42
                sourceSize: Qt.size(96, 96)
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4
                Heading {
                    text: qsTr("已登录小米账号")
                }
                Caption {
                    text: root.status.message || qsTr("在播放器的投放菜单中选择音箱")
                }
            }
            EchoSoftButton {
                text: qsTr("退出登录")
                colors: Theme.floating
                onClicked: root.plugin.executeCommand("speaker.logout", {})
            }
        }
    }

    ColumnLayout {
        Layout.fillWidth: true
        visible: !root.scanning
        spacing: 9
        RowLayout {
            Layout.fillWidth: true
            spacing: 14
            Heading {
                text: qsTr("投放方式")
            }
            EchoSelect {
                objectName: "deliveryMode"
                Layout.preferredWidth: 140
                colors: Theme.floating
                Accessible.name: qsTr("投放方式")
                options: [
                    {
                        label: qsTr("自动"),
                        value: "auto"
                    },
                    {
                        label: qsTr("局域网中转"),
                        value: "relay"
                    },
                    {
                        label: qsTr("公网直链"),
                        value: "direct"
                    }
                ]
                value: root.mode
                enabled: !root.busy
                onValueEdited: nextValue => root.plugin.executeCommand("speaker.mode", {
                        mode: nextValue
                    })
            }
        }
        Caption {
            text: root.mode === "relay" ? qsTr("电脑中转音频，可拖动进度。电脑和音箱需在同一局域网。") : root.mode === "direct" ? qsTr("音箱直接播放在线歌曲，支持异地投放，无法拖动进度。本地歌曲仍需局域网中转。") : qsTr("同一局域网内优先中转，可拖动进度。未找到音箱地址时使用公网直链，无法拖动进度。")
        }
        RowLayout {
            visible: root.signedIn && root.mode !== "relay"
            Layout.fillWidth: true
            Layout.topMargin: 4
            spacing: 14
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4
                Heading {
                    text: qsTr("公网直链使用标准音质")
                }
                Caption {
                    text: qsTr("异地播放卡顿时可开启，下一首生效。不影响本机和局域网中转。")
                }
            }
            EchoSwitch {
                objectName: "standardDirect"
                colors: Theme.floating
                Accessible.name: qsTr("公网直链使用标准音质")
                checked: !!root.status.standardDirect
                enabled: !root.busy
                onToggled: root.plugin.executeCommand("speaker.standardDirect", {
                    enabled: checked
                })
            }
        }
        RowLayout {
            visible: !!root.status.needsGrant && !root.busy
            spacing: 10
            Caption {
                text: qsTr("授权后，小米服务可获取歌曲的原始播放链接。")
            }
            EchoSoftButton {
                text: qsTr("授权直链")
                colors: Theme.floating
                accent: true
                onClicked: root.plugin.executeCommand("speaker.authorize", {})
            }
        }
    }

    ColumnLayout {
        Layout.fillWidth: true
        visible: root.signedIn
        spacing: 6
        RowLayout {
            Layout.fillWidth: true
            Heading {
                text: qsTr("我的音箱")
            }
            EchoSoftButton {
                objectName: "refreshSpeakers"
                text: qsTr("刷新设备")
                glyph: "refresh"
                plain: true
                colors: Theme.floating
                loading: root.busy
                onClicked: root.plugin.executeCommand("speaker.refresh", {})
            }
        }
        Repeater {
            model: root.status.devices || []
            delegate: ColumnLayout {
                id: speaker
                required property int index
                required property var modelData
                property bool editing: false
                Layout.fillWidth: true
                spacing: 10
                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: 1
                    color: Theme.floating.controlBorder
                    visible: speaker.index > 0
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.topMargin: 3
                    Layout.bottomMargin: 5
                    spacing: 10
                    EchoIcon {
                        name: "cast"
                        color: Theme.floating.iconSecondary
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: 4
                        Heading {
                            text: speaker.modelData.title || speaker.modelData.model || qsTr("小爱音箱")
                            font: Theme.font(13, Theme.semiboldWeight)
                        }
                        Caption {
                            text: [speaker.modelData.model, speaker.modelData.address ? (speaker.modelData.manual ? qsTr("手动填写") : qsTr("自动识别")) + " " + speaker.modelData.address : qsTr("未识别到局域网地址")].filter(Boolean).join(" · ")
                        }
                    }
                    EchoTag {
                        colors: Theme.floating
                        size: EchoTag.Small
                        tone: speaker.modelData.route === "局域网中转" || speaker.modelData.route === "公网直链" ? EchoTag.Accent : EchoTag.Muted
                        text: speaker.modelData.route
                    }
                    EchoSoftButton {
                        objectName: "editAddress-" + speaker.index
                        colors: Theme.floating
                        text: speaker.editing ? qsTr("收起") : speaker.modelData.address ? qsTr("修改 IP") : qsTr("填写 IP")
                        enabled: !root.busy
                        onClicked: speaker.editing = !speaker.editing
                    }
                }
                ColumnLayout {
                    visible: speaker.editing
                    Layout.fillWidth: true
                    Layout.bottomMargin: 6
                    spacing: 6
                    RowLayout {
                        Layout.fillWidth: true
                        EchoTextField {
                            id: address
                            objectName: "speakerAddress-" + speaker.index
                            Layout.fillWidth: true
                            colors: Theme.floating
                            placeholderText: qsTr("音箱的局域网 IPv4 地址")
                            text: speaker.modelData.address || ""
                            maximumLength: 15
                            readonly property bool valid: !text || (/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(text) && text.split(".").length === 4 && text.split(".").every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255))
                            clearable: true
                            onAccepted: if (apply.enabled)
                                apply.clicked()
                        }
                        EchoSoftButton {
                            id: apply
                            text: qsTr("应用")
                            colors: Theme.floating
                            accent: true
                            enabled: !root.busy && address.valid
                            onClicked: root.plugin.executeCommand("speaker.address", {
                                id: speaker.modelData.id,
                                address: address.text
                            })
                        }
                    }
                    Caption {
                        text: address.valid ? qsTr("在米家 App 中查看音箱 IP。清空后应用，可恢复自动识别。") : qsTr("请填写有效的局域网 IPv4 地址。")
                        color: address.valid ? Theme.floatingSecondaryText : Theme.floating.dangerText
                    }
                }
            }
        }
    }
    EchoSoftButton {
        visible: !root.signedIn && !!root.status.savedLogin && !root.busy
        Layout.alignment: Qt.AlignHCenter
        colors: Theme.floating
        plain: true
        text: qsTr("清除本机登录信息")
        onClicked: root.plugin.executeCommand("speaker.logout", {})
    }
    Caption {
        visible: !root.signedIn || !!root.status.savingFailed
        horizontalAlignment: Text.AlignHCenter
        text: root.status.savingFailed ? qsTr("登录信息保存失败，下次可能需要重新扫码") : qsTr("登录信息以明文保存在本机，退出登录后清除")
    }
}
