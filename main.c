#include <stdio.h>

int main(){
    //This is my first program! :)

    char item [50] = "";
    float price = 0.0f;
    int quantity = 0;
    char currency = '$';
    float total = 0.0f;

    printf("What item would you like to buy?: ");
    fgets(item, sizeof(item), stdin);

    printf("What is the price for each item?: ");
    scanf("%f", &price);

    printf("How many items would you like to buy?: ");
    scanf("%d", &quantity);

    total = price * quantity;

    printf("The total cost is: %c%.2f", currency,total);

    return 0;
}