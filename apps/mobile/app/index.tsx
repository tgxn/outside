import { Redirect } from "expo-router";
import { View } from "react-native";
import { ActivityIndicator } from "react-native-paper";
import { useSession } from "../src/session";

export default function Index() {
  const { creds, loading } = useSession();
  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator />
      </View>
    );
  }
  return <Redirect href={creds ? "/(tabs)/tracking" : "/pair"} />;
}
