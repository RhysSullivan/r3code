import { Text, View } from "react-native";
export const WebView = ({ style }) => (
  <View
    style={[
      {
        flex: 1,
        backgroundColor: "#8882",
        alignItems: "center",
        justifyContent: "center",
      },
      style,
    ]}
  >
    <Text style={{ color: "#888" }}>web view (not shown here)</Text>
  </View>
);
export default WebView;
export const SourceText = (p) => <Text>{p.children ?? p.text}</Text>;
